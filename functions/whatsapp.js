// WhatsApp providers: Meta WhatsApp Cloud API (preferred, real numbers) or Twilio sandbox.
// Missing config -> dry run (logged only).
import { createHmac, timingSafeEqual } from 'node:crypto';
import { logger } from 'firebase-functions';
import { getFirestore } from 'firebase-admin/firestore';
import { sendWhatsApp as sendTwilio } from './notifier.js';

const env = (k) => process.env[k];
const GRAPH = () => `https://graph.facebook.com/${env('META_GRAPH_VERSION') || 'v26.0'}`;
export const metaConfigured = () => Boolean(env('META_PHONE_NUMBER_ID'));

// Access token: Firestore config/whatsapp.token (set via setWhatsAppToken, no redeploy) overrides the META_WA_TOKEN secret.
// Clients can't read the config collection (firestore.rules); only the Admin SDK can.
let tokenCache = { value: null, at: 0 };
export async function waToken() {
  if (Date.now() - tokenCache.at < 60_000 && tokenCache.value) return tokenCache.value;
  let value = env('META_WA_TOKEN');
  try {
    const d = (await getFirestore().collection('config').doc('whatsapp').get()).data();
    if (d?.token) value = d.token;
  } catch (e) { logger.warn('config/whatsapp read failed', e.message); }
  tokenCache = { value, at: Date.now() };
  return value;
}
export const saveWaToken = async (token) => {
  await getFirestore().collection('config').doc('whatsapp').set({ token, updatedAt: new Date().toISOString() }, { merge: true });
  tokenCache = { value: token, at: Date.now() };
};
const digits = (n) => String(n || '').replace(/[^\d]/g, '');
// Mexico/Argentina: webhooks send 521.../549... but the send API and test allow-list expect 52.../54...
export const toWaId = (n) => { const d = digits(n); if (/^521\d{10}$/.test(d)) return '52' + d.slice(3); if (/^549\d{10}$/.test(d)) return '54' + d.slice(3); return d; };

// Free-form text only reaches users who messaged the business in the last 24h (customer service window).
// For alerts outside that window, Meta requires an approved template: set META_ALERT_TEMPLATE to its name.
export async function sendWhatsApp(body, to = env('ALERT_WHATSAPP_TO')) {
  if (!metaConfigured()) return sendTwilio(body);
  if (!to) { logger.info('[dry-run whatsapp: no ALERT_WHATSAPP_TO]', body); return 'dry-run'; }
  const res = await graphSend(to, { type: 'text', text: { body: body.slice(0, 4000), preview_url: false } });
  const err = await res.text();
  logger.info('whatsapp send', { to: toWaId(to), status: res.status, response: err.slice(0, 1000) });
  if (res.ok) return 'sent';
  // 131047 = outside the 24h window -> fall back to the approved template if one is configured.
  if (/131047|re-engagement/i.test(err) && env('META_ALERT_TEMPLATE')) {
    const tpl = await graphSend(to, {
      type: 'template',
      template: {
        name: env('META_ALERT_TEMPLATE'), language: { code: env('META_ALERT_TEMPLATE_LANG') || 'en' },
        ...(env('META_ALERT_TEMPLATE_HAS_PARAM') === 'true' ? { components: [{ type: 'body', parameters: [{ type: 'text', text: body.slice(0, 1000) }] }] } : {}),
      },
    });
    const tplBody = await tpl.text();
    logger.info('whatsapp template send', { to: toWaId(to), status: tpl.status, response: tplBody.slice(0, 1000) });
    if (tpl.ok) return 'sent-template';
    throw new Error(`Meta template ${tpl.status}: ${tplBody}`);
  }
  throw new Error(`Meta ${res.status}: ${err}`);
}

async function graphSend(to, message) {
  return fetch(`${GRAPH()}/${env('META_PHONE_NUMBER_ID')}/messages`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${await waToken()}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ messaging_product: 'whatsapp', recipient_type: 'individual', to: toWaId(to), ...message }),
  });
}

// Meta signs webhook POSTs with the app secret: X-Hub-Signature-256: sha256=<hex HMAC of raw body>.
export function validMetaSignature(rawBody, header) {
  const secret = env('META_APP_SECRET');
  if (!secret) return true; // not configured: accept (dev only)
  if (!header?.startsWith('sha256=') || !rawBody) return false;
  const expected = 'sha256=' + createHmac('sha256', secret).update(rawBody).digest('hex');
  return expected.length === header.length && timingSafeEqual(Buffer.from(expected), Buffer.from(header));
}

// Media in webhooks arrives as an id: GET /{id} -> { url, mime_type }, then GET url with the same token.
export async function downloadMetaMedia(mediaId) {
  const auth = { headers: { Authorization: `Bearer ${await waToken()}` } };
  const meta = await fetch(`${GRAPH()}/${mediaId}`, auth);
  if (!meta.ok) throw new Error(`media lookup ${meta.status}`);
  const { url, mime_type } = await meta.json();
  const file = await fetch(url, auth);
  if (!file.ok) throw new Error(`media download ${file.status}`);
  return { buf: Buffer.from(await file.arrayBuffer()), mimeType: mime_type };
}

// Flattens a Cloud API webhook payload into [{ from, id, type, text, mediaId, mimeType, fileName }].
export function parseMetaWebhook(body) {
  const out = [];
  for (const e of body?.entry || []) for (const c of e.changes || []) {
    for (const m of c.value?.messages || []) {
      const media = m.image || m.document;
      out.push({
        from: m.from, id: m.id, type: m.type,
        text: m.text?.body || m.button?.text || m.interactive?.button_reply?.title || media?.caption || '',
        mediaId: media?.id, mimeType: media?.mime_type, fileName: m.document?.filename,
      });
    }
  }
  return out;
}

// Delivery receipts: [{ id, status: sent|delivered|read|failed, recipient, errors: [{ code, title, message }] }].
export function parseMetaStatuses(body) {
  const out = [];
  for (const e of body?.entry || []) for (const c of e.changes || []) {
    for (const st of c.value?.statuses || []) {
      out.push({
        id: st.id, status: st.status, recipient: st.recipient_id, timestamp: st.timestamp,
        errors: (st.errors || []).map((x) => ({ code: x.code, title: x.title, message: x.message, details: x.error_data?.details })),
      });
    }
  }
  return out;
}

export const allowedSender = (from) => {
  const list = (env('WHATSAPP_ALLOWED_SENDERS') || env('ALERT_WHATSAPP_TO') || '').split(',').map(digits).filter(Boolean);
  const ok = !list.length || list.map(toWaId).includes(toWaId(from));
  if (!ok) console.warn('whatsapp: sender not allowed', digits(from));
  return ok;
};
