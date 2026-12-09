// Cloud Functions (2nd gen, Node 22).
//   extractDocument   HTTPS: { data(base64), mimeType } -> Gemini-extracted fields (used by the dashboard)
//   onUpload          Storage: uploads/* -> Gemini -> documents/{docId}
//   reconcile*        Firestore: any change to documents / transactions / overrides -> re-run matching,
//                     write matches/*, send WhatsApp + email alerts on new exceptions
//   twilioInbound     HTTPS: WhatsApp reply with a photo/PDF -> Gemini -> documents (closes the alert loop)
//   weeklySummary     Scheduled: Monday 09:00 IST KPI email; sendSummaryNow does the same on demand
//   inboundEmail      HTTPS (STRETCH, untested): Postmark inbound webhook -> same extraction
import { createHash } from 'node:crypto';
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
import { sendWhatsApp, sendEmail, sendRawEmail, validTwilioSignature, fetchTwilioMedia } from './notifier.js';
import { reconcile, collectRatePairs, ambiguousVendorPairs, summarize } from './shared/matcher.js';
import { createRateService } from './shared/fx.js';
import { alertsFor, summaryHtml } from './shared/notify.js';
import { BASE_CCY } from './shared/sampleData.js';

initializeApp();
const db = getFirestore();
const GEMINI_API_KEY = defineSecret('GEMINI_API_KEY');
// Must match the Firestore database / Storage bucket location (set FUNCTIONS_REGION in functions/.env).
setGlobalOptions({ region: process.env.FUNCTIONS_REGION || 'asia-south1', maxInstances: 5 });

const DASHBOARD_URL = () => process.env.DASHBOARD_URL || '';

// ---------- Extraction ----------
export const extractDocument = onRequest({ cors: true, secrets: [GEMINI_API_KEY], memory: '512MiB', timeoutSeconds: 60 }, async (req, res) => {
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
  if (!obj.name?.startsWith('uploads/')) return;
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
const fxCache = {
  get: async (k) => (await db.collection('fxRates').doc(k).get()).data()?.rate,
  set: (k, rate) => db.collection('fxRates').doc(k).set({ rate, source: 'ecb', at: new Date().toISOString() }),
};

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
const trigger = (path) => onDocumentWritten({ document: path, maxInstances: 1, concurrency: 1, secrets: [GEMINI_API_KEY] }, () => runReconcile());
export const reconcileOnDocument = trigger('documents/{id}');
export const reconcileOnTransaction = trigger('transactions/{id}');
export const reconcileOnOverride = trigger('overrides/{id}');

// ---------- WhatsApp reply with a photo/PDF ----------
// Point the Twilio sandbox "WHEN A MESSAGE COMES IN" webhook at this function's URL (set TWILIO_WEBHOOK_URL to the same URL).
export const twilioInbound = onRequest({ secrets: [GEMINI_API_KEY], timeoutSeconds: 120 }, async (req, res) => {
  const url = process.env.TWILIO_WEBHOOK_URL || `https://${req.get('host')}${req.originalUrl}`;
  if (!validTwilioSignature(url, req.body || {}, req.get('X-Twilio-Signature'))) return res.status(403).send('bad signature');
  const n = Number(req.body.NumMedia || 0);
  const reply = (text) => res.type('text/xml').send(`<?xml version="1.0" encoding="UTF-8"?><Response><Message>${xmlEsc(text)}</Message></Response>`);
  if (!n) return reply('Send a photo or PDF of the invoice/receipt and I will match it automatically.');
  const lines = [];
  for (let i = 0; i < Math.min(n, 5); i++) {
    const mimeType = req.body[`MediaContentType${i}`];
    if (!/pdf|image/.test(mimeType || '')) continue;
    try {
      const buf = await fetchTwilioMedia(req.body[`MediaUrl${i}`]);
      const fields = await extractFields({ data: buf.toString('base64'), mimeType });
      const ref = db.collection('documents').doc();
      const path = `uploads/whatsapp/${ref.id}`;
      const file = getStorage().bucket().file(path);
      await file.save(buf, { contentType: mimeType });
      await ref.set({ ...fields, id: ref.id, source: 'whatsapp', fileUrl: await getDownloadURL(file), mimeType });
      lines.push(`✅ Read ${fields.vendor}, ${fields.amount} ${fields.currency} (${fields.date}). Matching now.`);
    } catch (e) {
      logger.error('whatsapp media failed', e);
      lines.push("❌ Couldn't read one of the files. Try a clearer photo or a PDF.");
    }
  }
  reply(lines.join('\n') || 'Only photos and PDFs are supported.');
});
const xmlEsc = (s) => String(s).replace(/[<>&]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c]));

// ---------- Weekly summary ----------
async function sendSummary() {
  const [docs, txns, matches] = await Promise.all(['documents', 'transactions', 'matches'].map((c) => db.collection(c).get()));
  const documents = docs.docs.map((d) => ({ id: d.id, ...d.data() }));
  const transactions = txns.docs.map((d) => ({ id: d.id, ...d.data() }));
  const results = matches.docs.map((d) => d.data());
  const fx = createRateService({ cache: fxCache });
  await fx.prefetch(transactions.map((t) => ({ from: t.currency, to: BASE_CCY, date: t.date })));
  const toBase = (a, ccy, date) => a * (fx.getRate(ccy, BASE_CCY, date) || 0);
  const k = summarize(results, { documents, transactions, toBase });
  const docById = Object.fromEntries(documents.map((d) => [d.id, d]));
  const txnById = Object.fromEntries(transactions.map((t) => [t.id, t]));
  const topFees = results.filter((r) => r.feeAmount > 0 && r.documentId && r.transactionId)
    .sort((a, b) => b.feeAmount - a.feeAmount).slice(0, 5)
    .map((r) => ({ vendor: docById[r.documentId]?.vendor, fee: r.feeAmount, ccy: txnById[r.transactionId]?.currency, pct: r.impliedFee }));
  await sendRawEmail(`📊 MatchPoint weekly: ${k.autoMatchedPct}% auto-matched, ${k.exceptions} open`, summaryHtml(k, { baseCcy: BASE_CCY, dashboardUrl: DASHBOARD_URL(), topFees }));
  return k;
}
export const weeklySummary = onSchedule({ schedule: 'every monday 09:00', timeZone: 'Asia/Kolkata' }, () => sendSummary().then(() => undefined));
export const sendSummaryNow = onRequest({ cors: true }, async (_req, res) => res.json(await sendSummary()));
