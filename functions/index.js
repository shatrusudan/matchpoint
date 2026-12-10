// Cloud Functions (2nd gen, Node 22).
//   extractDocument   HTTPS: { data(base64), mimeType } -> Gemini-extracted fields (dashboard, no storage)
//   onUpload          Storage: uploads/* -> Gemini -> documents/{docId}
//   ingest            HTTPS + API key: Gmail / Drive Apps Scripts push PDFs here -> Gemini -> documents
//   report            HTTPS + API key: JSON rows + KPIs for the Google Sheets export
//   mcp               HTTPS + API key: MatchPoint as a remote MCP server (Streamable HTTP)
//   reconcile*        Firestore: any change to documents / transactions / overrides -> re-run matching,
//                     write matches/*, send WhatsApp + email alerts on new exceptions
//   whatsappWebhook   HTTPS: Meta WhatsApp Cloud API webhook (verify + messages): commands and photo/PDF replies
//   twilioInbound     HTTPS: same, for the Twilio sandbox
//   weeklySummary     Scheduled: Monday 09:00 IST KPI email; sendSummaryNow does the same on demand
//   inboundEmail      HTTPS (STRETCH, untested): Postmark inbound webhook -> same extraction
import { createHash, timingSafeEqual } from 'node:crypto';
import { initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { getStorage, getDownloadURL } from 'firebase-admin/storage';
import { onRequest } from 'firebase-functions/v2/https';
import { onObjectFinalized } from 'firebase-functions/v2/storage';
import { onDocumentWritten } from 'firebase-functions/v2/firestore';
import { onSchedule } from 'firebase-functions/v2/scheduler';
import { setGlobalOptions } from 'firebase-functions/v2';
import { defineSecret } from 'firebase-functions/params';
import { logger } from 'firebase-functions';

import { extractFields, sameMerchant } from './gemini.js';
import { sendEmail, sendRawEmail, validTwilioSignature, fetchTwilioMedia } from './notifier.js';
import { sendWhatsApp, validMetaSignature, downloadMetaMedia, parseMetaWebhook, parseMetaStatuses, allowedSender, saveWaToken } from './whatsapp.js';
import { loadState, setOverride, fxCache } from './state.js';
import { handleMcp } from './mcp.js';
import { reconcile, collectRatePairs, ambiguousVendorPairs } from './shared/matcher.js';
import { createRateService } from './shared/fx.js';
import { alertsFor, summaryHtml } from './shared/notify.js';
import { handleCommand, reportRows, feeReport } from './shared/insights.js';

initializeApp();
const db = getFirestore();
const GEMINI_API_KEY = defineSecret('GEMINI_API_KEY');
// Shared key for ingest/report/mcp (Apps Scripts and MCP clients send it). Generate any long random string.
const MATCHPOINT_API_KEY = defineSecret('MATCHPOINT_API_KEY');
// Meta WhatsApp Cloud API: permanent/system-user access token + app secret (for webhook signatures).
const META_WA_TOKEN = defineSecret('META_WA_TOKEN');
const META_APP_SECRET = defineSecret('META_APP_SECRET');
// Twilio sandbox (fallback provider when Meta isn't configured). Account SID etc. live in functions/.env.
const TWILIO_AUTH_TOKEN = defineSecret('TWILIO_AUTH_TOKEN');
const WA_SECRETS = [META_WA_TOKEN, META_APP_SECRET, TWILIO_AUTH_TOKEN];

// Must match the Firestore database location (set FUNCTIONS_REGION in functions/.env).
setGlobalOptions({ region: process.env.FUNCTIONS_REGION || 'asia-south1', maxInstances: 5 });

const DASHBOARD_URL = () => process.env.DASHBOARD_URL || '';

// ---------- Shared ingestion: bytes -> Storage + Gemini -> documents/{id} ----------
// Dedupes by content hash, so a PDF that arrives by Gmail and Drive (or twice) is stored once.
async function ingestBuffer({ buf, mimeType, fileName = 'document', source, meta = {} }) {
  const hash = createHash('sha256').update(buf).digest('hex').slice(0, 20);
  const ref = db.collection('documents').doc(`h-${hash}`);
  const existing = await ref.get();
  if (existing.exists) return { duplicate: true, ...existing.data() };
  const fields = await extractFields({ data: buf.toString('base64'), mimeType });
  const file = getStorage().bucket().file(`uploads/${source}/${hash}-${fileName.replace(/[^\w.-]/g, '_')}`);
  await file.save(buf, { contentType: mimeType, metadata: { metadata: { docId: ref.id, skipTrigger: 'true' } } });
  const doc = { ...fields, id: ref.id, source, fileName, fileUrl: await getDownloadURL(file), mimeType, meta, ingestedAt: new Date().toISOString() };
  await ref.set(doc);
  return doc;
}

const apiKeyOk = (req) => {
  const given = String(req.get('x-matchpoint-key') || req.get('authorization')?.replace(/^Bearer\s+/i, '') || req.query.key || '');
  const want = MATCHPOINT_API_KEY.value();
  return Boolean(want) && given.length === want.length && timingSafeEqual(Buffer.from(given), Buffer.from(want));
};

// ---------- Extraction ----------
export const extractDocument = onRequest({ cors: true, secrets: [GEMINI_API_KEY], memory: '512MiB', timeoutSeconds: 120 }, async (req, res) => {
  if (req.method !== 'POST') return res.status(405).send('POST only');
  const { data, mimeType, text } = req.body || {};
  if (!text && (!data || !mimeType)) return res.status(400).send('Need { data, mimeType } or { text }');
  if (data && data.length > 14_000_000) return res.status(413).send('File too large for inline extraction (~10 MB max)');
  try {
    res.json(await extractFields({ data, mimeType, text }));
  } catch (e) {
    logger.error('extract failed', e);
    res.status(500).send(String(e.message || e));
  }
});

export const onUpload = onObjectFinalized({ region: process.env.STORAGE_REGION || process.env.FUNCTIONS_REGION || 'asia-south1', secrets: [GEMINI_API_KEY], memory: '512MiB', timeoutSeconds: 120 }, async (event) => {
  const obj = event.data;
  // Only dashboard uploads; files saved by ingestBuffer are already processed.
  if (!obj.name?.startsWith('uploads/') || obj.metadata?.skipTrigger === 'true') return;
  const file = getStorage().bucket(obj.bucket).file(obj.name);
  const [buf] = await file.download();
  const docId = obj.metadata?.docId || obj.name.split('/').pop().replace(/[^\w-]/g, '_');
  const ref = db.collection('documents').doc(docId);
  try {
    const fields = await extractFields({ data: buf.toString('base64'), mimeType: obj.contentType || 'application/pdf' });
    const fileUrl = await getDownloadURL(file);
    await ref.set({ ...fields, id: docId, source: 'upload', fileName: obj.name.split('/').pop(), fileUrl, mimeType: obj.contentType });
  } catch (e) {
    logger.error('upload extraction failed', e);
    await db.collection('alerts').add({ at: new Date().toISOString(), channel: 'email', severity: 'high', title: 'Extraction failed', text: `Couldn't read ${obj.name}: ${e.message}`, resultId: null });
  }
});

// Gmail / Drive Apps Scripts (see /apps-script) POST { fileName, mimeType, data(base64), source, meta }.
export const ingest = onRequest({ secrets: [GEMINI_API_KEY, MATCHPOINT_API_KEY], memory: '512MiB', timeoutSeconds: 180 }, async (req, res) => {
  if (req.method !== 'POST') return res.status(405).send('POST only');
  if (!apiKeyOk(req)) return res.status(401).send('bad key');
  const { fileName, mimeType, data, source = 'api', meta = {} } = req.body || {};
  if (!data || !/pdf|image/.test(mimeType || '')) return res.status(400).send('Need base64 data with a PDF or image mimeType');
  try {
    const doc = await ingestBuffer({ buf: Buffer.from(data, 'base64'), mimeType, fileName, source, meta });
    res.json({ ok: true, id: doc.id, duplicate: Boolean(doc.duplicate), vendor: doc.vendor, amount: doc.amount, currency: doc.currency, date: doc.date });
  } catch (e) {
    logger.error('ingest failed', e);
    res.status(500).send(String(e.message || e));
  }
});

// Google Sheets export pulls this.
export const report = onRequest({ cors: true, secrets: [MATCHPOINT_API_KEY] }, async (req, res) => {
  if (!apiKeyOk(req)) return res.status(401).send('bad key');
  const s = await loadState();
  res.json({ kpis: s.kpis, baseCcy: s.baseCcy, rows: reportRows(s.view), fees: feeReport(s.view, 10), generatedAt: new Date().toISOString() });
});

// Remote MCP server. Connect with URL .../mcp and header "Authorization: Bearer <MATCHPOINT_API_KEY>"
// (or .../mcp?key=<key> for clients that only take a URL).
export const mcp = onRequest({ secrets: [MATCHPOINT_API_KEY], timeoutSeconds: 60 }, async (req, res) => {
  if (!apiKeyOk(req)) return res.status(401).json({ jsonrpc: '2.0', error: { code: -32001, message: 'Unauthorized' }, id: null });
  try { await handleMcp(req, res); } catch (e) {
    logger.error('mcp failed', e);
    if (!res.headersSent) res.status(500).json({ jsonrpc: '2.0', error: { code: -32603, message: 'Internal error' }, id: null });
  }
});

// STRETCH (untested): Postmark inbound JSON -> extract each PDF/image attachment, or the text body.
export const inboundEmail = onRequest({ secrets: [GEMINI_API_KEY], timeoutSeconds: 120 }, async (req, res) => {
  const p = req.body || {};
  const atts = (p.Attachments || []).filter((a) => /pdf|image/.test(a.ContentType));
  const inputs = atts.length ? atts.map((a) => ({ data: a.Content, mimeType: a.ContentType })) : [{ text: p.TextBody || p.HtmlBody || '' }];
  const ids = [];
  for (const input of inputs) {
    const fields = await extractFields(input);
    const ref = db.collection('documents').doc();
    await ref.set({ ...fields, id: ref.id, source: 'email', from: p.From || null });
    ids.push(ref.id);
  }
  res.json({ ok: true, ids });
});

// ---------- Matching + alerts ----------
async function runReconcile() {
  const [docs, txns, ovs, prev] = await Promise.all(
    ['documents', 'transactions', 'overrides', 'matches'].map((c) => db.collection(c).get()),
  );
  const documents = docs.docs.map((d) => ({ id: d.id, ...d.data() })).filter((d) => d.amount && d.currency && d.date);
  const transactions = txns.docs.map((d) => ({ id: d.id, ...d.data() }));
  const overrides = Object.fromEntries(ovs.docs.map((d) => [d.id, d.data()]));

  const fx = createRateService({ cache: fxCache });
  await fx.prefetch(collectRatePairs(documents, transactions));
  const vendorHints = await geminiVendorHints(documents, transactions, fx.getRate);
  const results = reconcile({ documents, transactions, getRate: fx.getRate, overrides, vendorHints });

  // Write matches (doc id = result id), delete stale ones.
  const keep = new Set(results.map((r) => r.id));
  const batch = db.batch();
  results.forEach((r) => batch.set(db.collection('matches').doc(safeId(r.id)), r));
  prev.docs.filter((d) => !keep.has(d.data().id)).forEach((d) => batch.delete(d.ref));
  await batch.commit();

  // Alerts: compare with the previous result for the same transaction (or document).
  const prevBy = {};
  prev.docs.forEach((d) => { const r = d.data(); prevBy[r.transactionId || r.id] = r; });
  const ctx = {
    docById: Object.fromEntries(documents.map((d) => [d.id, d])),
    txnById: Object.fromEntries(transactions.map((t) => [t.id, t])),
    dashboardUrl: DASHBOARD_URL(),
  };
  const fresh = [];
  for (const r of results) {
    for (const a of alertsFor(r, prevBy[r.transactionId || r.id], ctx)) {
      // create() fails if the alert already exists: concurrent runs can't double-send.
      const channel = a.severity === 'high' ? 'whatsapp' : 'email';
      try {
        await db.collection('alerts').doc(safeId(a.id)).create({ ...a, channel, at: new Date().toISOString() });
        fresh.push({ ...a, channel });
      } catch { /* already alerted */ }
    }
  }
  if (!fresh.length) return;
  // WhatsApp only for high-severity items (missing invoice / duplicate); one email digest for everything.
  await Promise.allSettled([
    ...fresh.filter((a) => a.channel === 'whatsapp').map((a) => sendWhatsApp(a.text)),
    sendEmail(fresh, DASHBOARD_URL()),
  ]).then((rs) => rs.filter((r) => r.status === 'rejected').forEach((r) => logger.error('notify failed', r.reason)));
}

// Ask Gemini only about pairs whose amount/date fit but names differ; cache answers in vendorHints/*.
async function geminiVendorHints(documents, transactions, getRate) {
  if (process.env.GEMINI_TIEBREAK === 'false' || !process.env.GEMINI_API_KEY) return {};
  const pairs = ambiguousVendorPairs(documents, transactions, getRate);
  if (!pairs.length) return {};
  const hints = {};
  const todo = [];
  await Promise.all(pairs.map(async (p) => {
    const snap = await db.collection('vendorHints').doc(hashId(p.key)).get();
    if (snap.exists) hints[p.key] = snap.data().score; else todo.push(p);
  }));
  if (todo.length) {
    try {
      const fresh = await sameMerchant(todo.slice(0, 40));
      await Promise.all(Object.entries(fresh).map(([key, score]) => {
        hints[key] = score;
        return db.collection('vendorHints').doc(hashId(key)).set({ key, score, model: 'gemini', at: new Date().toISOString() });
      }));
    } catch (e) { logger.warn('gemini tie-break skipped', e.message); }
  }
  return hints;
}

const hashId = (s) => createHash('sha1').update(s).digest('hex');
const safeId = (s) => String(s).replace(/[/.#$[\]]/g, '_').slice(0, 1400);
const trigger = (path) => onDocumentWritten({ document: path, maxInstances: 1, concurrency: 1, secrets: [GEMINI_API_KEY, ...WA_SECRETS] }, () => runReconcile());
export const reconcileOnDocument = trigger('documents/{id}');
export const reconcileOnTransaction = trigger('transactions/{id}');
export const reconcileOnOverride = trigger('overrides/{id}');

// ---------- WhatsApp conversations (commands + photo/PDF replies) ----------
// Same brain for Meta and Twilio: returns the reply text.
async function handleWhatsApp({ from, text, media = [] }) {
  if (!allowedSender(from)) return null; // ignore strangers (set WHATSAPP_ALLOWED_SENDERS)
  if (media.length) {
    const lines = [];
    for (const m of media.slice(0, 5)) {
      if (!/pdf|image/.test(m.mimeType || '')) continue;
      try {
        const { buf, mimeType } = await m.fetch();
        const d = await ingestBuffer({ buf, mimeType: mimeType || m.mimeType, fileName: m.fileName || 'whatsapp', source: 'whatsapp', meta: { from } });
        lines.push(d.duplicate ? `ℹ️ Already have ${d.vendor} ${d.amount} ${d.currency}.` : `✅ Read ${d.vendor}, ${d.amount} ${d.currency} (${d.date}). Matching now; send "missing" in a few seconds.`);
      } catch (e) {
        logger.error('whatsapp media failed', e);
        lines.push("❌ Couldn't read that file. Try a clearer photo or a PDF.");
      }
    }
    return lines.join('\n') || 'Only photos and PDFs are supported.';
  }
  const s = await loadState();
  const { reply, action } = handleCommand(text, { view: s.view, kpis: s.kpis, baseCcy: s.baseCcy });
  if (action) await setOverride(action.transactionId, action.override, `whatsapp:${from}`);
  return reply + (/report|summary/i.test(text) && DASHBOARD_URL() ? `\n${DASHBOARD_URL()}` : '');
}

// Meta WhatsApp Cloud API webhook. In the Meta app dashboard: WhatsApp > Configuration > Webhook:
// callback URL = this function's URL, verify token = META_VERIFY_TOKEN, subscribe to "messages".
export const whatsappWebhook = onRequest({ secrets: [GEMINI_API_KEY, ...WA_SECRETS], timeoutSeconds: 120 }, async (req, res) => {
  if (req.method === 'GET') {
    const ok = req.query['hub.mode'] === 'subscribe' && req.query['hub.verify_token'] === process.env.META_VERIFY_TOKEN;
    return ok ? res.status(200).send(String(req.query['hub.challenge'])) : res.sendStatus(403);
  }
  if (!validMetaSignature(req.rawBody, req.get('X-Hub-Signature-256'))) { logger.warn('whatsapp webhook: bad signature'); return res.sendStatus(401); }
  for (const st of parseMetaStatuses(req.body)) {
    (st.status === 'failed' ? logger.error : logger.info)('whatsapp status', st);
  }
  const msgs = parseMetaWebhook(req.body);
  if (msgs.length) logger.info('whatsapp inbound', msgs.map((m) => ({ id: m.id, from: m.from, type: m.type, text: (m.text || '').slice(0, 80) })));
  // Dedupe retries: Meta re-delivers if we're slow, so record message ids first.
  const fresh = [];
  for (const m of msgs) {
    try { await db.collection('waMessages').doc(m.id).create({ from: m.from, at: new Date().toISOString() }); fresh.push(m); } catch { /* seen */ }
  }
  for (const m of fresh) {
    const media = m.mediaId ? [{ mimeType: m.mimeType, fileName: m.fileName, fetch: () => downloadMetaMedia(m.mediaId) }] : [];
    try {
      const reply = await handleWhatsApp({ from: m.from, text: m.text, media });
      if (!reply) { logger.info('whatsapp: no reply (sender not allowed?)', { from: m.from }); continue; }
      logger.info('whatsapp reply result', { to: m.from, result: await sendWhatsApp(reply, m.from) });
    } catch (e) { logger.error('whatsapp handling failed', e); }
  }
  res.sendStatus(200);
});

// Rotate the Meta access token without a redeploy. POST token=EAA... with the MatchPoint API key.
export const setWhatsAppToken = onRequest({ secrets: [MATCHPOINT_API_KEY] }, async (req, res) => {
  if (req.method !== 'POST') return res.status(405).send('POST only');
  if (!apiKeyOk(req)) return res.status(401).send('bad key');
  const token = String(req.body?.token || '').trim();
  if (!/^EAA[\w]{20,}$/.test(token)) return res.status(400).send('expected a Meta access token (EAA...)');
  const check = await fetch(`https://graph.facebook.com/${process.env.META_GRAPH_VERSION || 'v26.0'}/${process.env.META_PHONE_NUMBER_ID}?fields=display_phone_number`, { headers: { Authorization: `Bearer ${token}` } });
  if (!check.ok) return res.status(400).send(`Meta rejected the token: ${await check.text()}`);
  await saveWaToken(token);
  res.send(`saved; sending as ${(await check.json()).display_phone_number}`);
});

// Twilio sandbox webhook ("When a message comes in"). Set TWILIO_WEBHOOK_URL to the same URL for signature checks.
export const twilioInbound = onRequest({ secrets: [GEMINI_API_KEY, TWILIO_AUTH_TOKEN], timeoutSeconds: 120 }, async (req, res) => {
  const url = process.env.TWILIO_WEBHOOK_URL || `https://${req.get('host')}${req.originalUrl}`;
  if (!validTwilioSignature(url, req.body || {}, req.get('X-Twilio-Signature'))) return res.status(403).send('bad signature');
  const n = Number(req.body.NumMedia || 0);
  const media = Array.from({ length: Math.min(n, 5) }, (_, i) => ({
    mimeType: req.body[`MediaContentType${i}`],
    fetch: async () => ({ buf: await fetchTwilioMedia(req.body[`MediaUrl${i}`]), mimeType: req.body[`MediaContentType${i}`] }),
  }));
  const reply = await handleWhatsApp({ from: String(req.body.From || '').replace('whatsapp:', ''), text: req.body.Body, media });
  res.type('text/xml').send(`<?xml version="1.0" encoding="UTF-8"?><Response>${reply ? `<Message>${xmlEsc(reply)}</Message>` : ''}</Response>`);
});
const xmlEsc = (s) => String(s).replace(/[<>&]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c]));

// ---------- Weekly summary ----------
async function sendSummary() {
  const s = await loadState();
  const topFees = feeReport(s.view, 5).map((f) => ({ vendor: f.vendor, fee: f.feeAmount, ccy: f.currency, pct: f.feePct / 100 }));
  await sendRawEmail(`📊 MatchPoint weekly: ${s.kpis.autoMatchedPct}% auto-matched, ${s.kpis.exceptions} open`, summaryHtml(s.kpis, { baseCcy: s.baseCcy, dashboardUrl: DASHBOARD_URL(), topFees }));
  return s.kpis;
}
export const weeklySummary = onSchedule({ schedule: 'every monday 09:00', timeZone: 'Asia/Kolkata' }, () => sendSummary().then(() => undefined));
export const sendSummaryNow = onRequest({ cors: true }, async (_req, res) => res.json(await sendSummary()));
