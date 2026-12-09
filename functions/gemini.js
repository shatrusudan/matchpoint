// Gemini structured extraction: PDF / image / plain email text -> strict JSON.
import { GoogleGenAI } from '@google/genai';

export const GEMINI_MODEL = process.env.GEMINI_MODEL || 'gemini-3.8-flash'; // current stable Flash (Dec 2026)
// Used when the main model is overloaded (503) or rate-limited (429), so a live demo doesn't stall.
export const GEMINI_FALLBACK_MODEL = process.env.GEMINI_FALLBACK_MODEL || 'gemini-3.6-flash';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const retryable = (e) => [429, 500, 503].includes(e?.status) || /UNAVAILABLE|RESOURCE_EXHAUSTED/.test(String(e?.message));

// Try the main model twice, then the fallback model twice.
async function generate(request) {
  let lastErr;
  for (const model of [GEMINI_MODEL, GEMINI_FALLBACK_MODEL]) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await ai().models.generateContent({ ...request, model });
        return { res, model };
      } catch (e) {
        lastErr = e;
        if (!retryable(e)) throw e;
        await sleep(800 * (attempt + 1));
      }
    }
  }
  throw lastErr;
}

const SCHEMA = {
  type: 'object',
  properties: {
    doc_type: { type: 'string', enum: ['INVOICE', 'RECEIPT', 'OTHER'] },
    vendor_name: { type: 'string', description: 'Legal name of the seller as printed on the document' },
    date: { type: 'string', description: 'Issue date, ISO 8601 YYYY-MM-DD' },
    amount: { type: 'number', description: 'Grand total including tax' },
    currency: { type: 'string', description: 'ISO 4217 code, e.g. USD, EUR, INR. Infer from symbol and vendor country if needed.' },
    tax_id: { type: ['string', 'null'], description: 'VAT / GSTIN / EIN / ABN if present' },
    line_items: {
      type: 'array',
      items: { type: 'object', properties: { description: { type: 'string' }, amount: { type: 'number' } }, required: ['description', 'amount'] },
    },
    confidence: { type: 'number', description: '0..1, how sure you are about amount and currency' },
  },
  required: ['doc_type', 'vendor_name', 'date', 'amount', 'currency', 'confidence'],
};

const PROMPT = `You extract accounting data from an invoice or receipt for cross-border reconciliation.
Return only the JSON matching the schema. Use the grand total (after tax). Dates must be YYYY-MM-DD;
interpret ambiguous dates using the vendor's country convention. Currency must be an ISO 4217 code:
"$" alone with a US address is USD, "₹" is INR, "€" is EUR, "£" is GBP.`;

let client;
const ai = () => (client ??= new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY }));

// input: { data: base64, mimeType } for files, or { text } for email bodies.
export async function extractFields(input) {
  const parts = input.text ? [{ text: input.text }] : [{ inlineData: { mimeType: input.mimeType, data: input.data } }];
  const { res, model } = await generate({
    contents: [{ role: 'user', parts: [...parts, { text: PROMPT }] }],
    config: { responseMimeType: 'application/json', responseJsonSchema: SCHEMA, temperature: 0 },
  });
  const j = JSON.parse(res.text);
  return {
    docType: j.doc_type === 'RECEIPT' ? 'RECEIPT' : 'INVOICE',
    vendor: j.vendor_name,
    date: j.date,
    amount: Number(j.amount),
    currency: String(j.currency || '').toUpperCase(),
    taxId: j.tax_id || null,
    lineItems: j.line_items || [],
    confidence: j.confidence,
    model,
  };
}

// Batched merchant tie-break: [{ key, vendor, descriptor }] -> { [key]: 0..1 }.
// Only called for pairs whose amount and date already line up (see ambiguousVendorPairs), so it stays cheap.
export async function sameMerchant(pairs) {
  if (!pairs.length) return {};
  const list = pairs.map((p, i) => `${i}. invoice vendor: "${p.vendor}" | bank descriptor: "${p.descriptor}"`).join('\n');
  const { res } = await generate({
    contents: [{ role: 'user', parts: [{ text:
      `For each line, decide whether the card/bank statement descriptor is a charge from the same merchant as the invoice vendor.
Consider parent companies, payment processors (PAYPAL *, SQ *, STRIPE), brand vs legal names and abbreviations.
${list}` }] }],
    config: {
      responseMimeType: 'application/json',
      temperature: 0,
      responseJsonSchema: {
        type: 'array',
        items: { type: 'object', properties: { index: { type: 'integer' }, same: { type: 'boolean' }, confidence: { type: 'number' } }, required: ['index', 'same', 'confidence'] },
      },
    },
  });
  const out = {};
  for (const r of JSON.parse(res.text)) {
    const p = pairs[r.index];
    if (p) out[p.key] = r.same ? Math.min(1, Math.max(0, r.confidence)) : 0;
  }
  return out;
}
