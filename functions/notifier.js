// Twilio WhatsApp + Resend email via plain REST (no SDKs). Missing config -> dry run (logged only).
import { createHmac, timingSafeEqual } from 'node:crypto';
import { logger } from 'firebase-functions';
import { emailHtml } from './shared/notify.js';

const env = (k) => process.env[k];

export async function sendWhatsApp(body) {
  const sid = env('TWILIO_ACCOUNT_SID'), token = env('TWILIO_AUTH_TOKEN'), to = env('ALERT_WHATSAPP_TO');
  const from = env('TWILIO_WHATSAPP_FROM') || 'whatsapp:+14155238886'; // Twilio sandbox number (verify in your console)
  if (!sid || !token || !to) { logger.info('[dry-run whatsapp]', body); return 'dry-run'; }
  const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
    method: 'POST',
    headers: { Authorization: `Basic ${Buffer.from(`${sid}:${token}`).toString('base64')}`, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ From: from, To: to.startsWith('whatsapp:') ? to : `whatsapp:${to}`, Body: body }),
  });
  if (!res.ok) throw new Error(`Twilio ${res.status}: ${await res.text()}`);
  return 'sent';
}

export async function sendEmail(alerts, dashboardUrl) {
  return sendRawEmail(`⚠️ ${alerts.length} reconciliation alert(s)`, emailHtml(alerts, dashboardUrl));
}

export async function sendRawEmail(subject, html) {
  const key = env('RESEND_API_KEY'), to = env('ALERT_EMAIL_TO');
  const from = env('ALERT_EMAIL_FROM') || 'MatchPoint <onboarding@resend.dev>';
  if (!key || !to) { logger.info('[dry-run email]', subject); return 'dry-run'; }
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from, to: to.split(','), subject, html }),
  });
  if (!res.ok) throw new Error(`Resend ${res.status}: ${await res.text()}`);
  return 'sent';
}

// Twilio signs webhooks: base64(HMAC-SHA1(authToken, url + sorted key/value pairs)).
export function validTwilioSignature(url, params, signature) {
  const token = env('TWILIO_AUTH_TOKEN');
  if (!token) return true; // dry-run/dev: nothing to validate against
  const data = url + Object.keys(params).sort().map((k) => k + params[k]).join('');
  const expected = createHmac('sha1', token).update(data).digest('base64');
  return Boolean(signature) && expected.length === signature.length && timingSafeEqual(Buffer.from(expected), Buffer.from(signature));
}

// Media URLs need the account's basic auth when "HTTP Basic Authentication for media" is on.
export async function fetchTwilioMedia(url) {
  const sid = env('TWILIO_ACCOUNT_SID'), token = env('TWILIO_AUTH_TOKEN');
  const res = await fetch(url, sid && token ? { headers: { Authorization: `Basic ${Buffer.from(`${sid}:${token}`).toString('base64')}` } } : {});
  if (!res.ok) throw new Error(`media ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}
