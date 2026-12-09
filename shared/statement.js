// Bank/card statement rows -> transactions. Column names vary by bank, so we match by keywords.
// Pure function: the caller parses CSV text into { fields, rows } (PapaParse in the browser).
import { ACCOUNT_CCY } from './sampleData.js';

// Keyword order = priority. `exclude` keeps generic words like "amount" from grabbing the foreign-currency column.
const norm = (h) => h.toLowerCase().replace(/[^a-z]/g, ' ');
const pick = (headers, words, exclude = []) => {
  for (const w of words) {
    const h = headers.find((x) => norm(x).includes(w) && !exclude.some((e) => norm(x).includes(e)));
    if (h) return h;
  }
};
const FOREIGN = ['foreign', 'original'];

export function mapStatement({ fields, rows }, { idPrefix = `csv-${Date.now()}`, defaultCurrency = ACCOUNT_CCY } = {}) {
  const h = fields || [];
  const col = {
    date: pick(h, ['transaction date', 'txn date', 'posting date', 'value date', 'date']),
    desc: pick(h, ['description', 'narration', 'merchant', 'details', 'particulars', 'payee']),
    debit: pick(h, ['local settled', 'settled', 'billing amount', 'amount inr', 'debit', 'withdrawal', 'amount'], [...FOREIGN, 'credit', 'deposit']),
    credit: pick(h, ['credit', 'deposit'], FOREIGN),
    ccy: pick(h, ['settled currency', 'billing currency', 'currency'], FOREIGN),
    foreign: pick(h, ['foreign amount', 'original amount', 'transaction amount']),
    foreignCcy: pick(h, ['foreign currency', 'original currency', 'transaction currency']),
  };
  if (!col.date || !col.desc || !col.debit) {
    throw new Error(`Couldn't find date/description/amount columns. Found: ${h.join(', ')}`);
  }
  return rows
    .map((row, i) => {
      const raw = num(row[col.debit]);
      // Skip refunds/credits: positive amount in a dedicated credit column, or a "CR" marker.
      if (!raw && col.credit && num(row[col.credit])) return null;
      if (/\bcr\b/i.test(String(row[col.debit]))) return null;
      const amount = Math.abs(raw);
      const date = toIso(row[col.date]);
      if (!amount || !date) return null;
      return {
        id: `${idPrefix}-${i}`,
        date,
        description: String(row[col.desc] ?? '').trim(),
        amount,
        currency: (col.ccy && String(row[col.ccy] ?? '').trim().toUpperCase()) || defaultCurrency,
        foreignAmount: col.foreign ? Math.abs(num(row[col.foreign])) || null : null,
        foreignCurrency: col.foreignCcy ? String(row[col.foreignCcy] ?? '').trim().toUpperCase() || null : null,
        source: 'csv',
      };
    })
    .filter(Boolean);
}

// "1,371.42", "₹ 1,371.42 Dr", "(412.00)" -> number
export const num = (v) => {
  const s = String(v ?? '');
  const n = Number(s.replace(/[^0-9.\-]/g, '')) || 0;
  return /^\s*\(.*\)\s*$/.test(s) ? -n : n;
};

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };

// Accepts 2026-11-05, 05/11/2026, 05-11-26, 05 Nov 2026, 5-Nov-26, Nov 5, 2026.
// Slash/dash numeric dates are read as DD/MM/YYYY (Indian banks); MM/DD only when DD/MM is impossible.
export function toIso(v) {
  const s = String(v ?? '').trim();
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return fmt(m[1], m[2], m[3]);
  m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})$/);
  if (m) {
    const [, a, b, y] = m;
    return Number(b) > 12 ? fmt(yr(y), a, b) : fmt(yr(y), b, a);
  }
  m = s.match(/^(\d{1,2})[\s-]([A-Za-z]{3})[a-z]*[\s-,]+(\d{2,4})$/);
  if (m && MONTHS[m[2].toLowerCase()]) return fmt(yr(m[3]), MONTHS[m[2].toLowerCase()], m[1]);
  m = s.match(/^([A-Za-z]{3})[a-z]*\s+(\d{1,2}),?\s+(\d{4})$/);
  if (m && MONTHS[m[1].toLowerCase()]) return fmt(m[3], MONTHS[m[1].toLowerCase()], m[2]);
  return null;
}
const yr = (y) => (y.length === 2 ? `20${y}` : y);
const fmt = (y, mo, day) => {
  const iso = `${y}-${String(mo).padStart(2, '0')}-${String(day).padStart(2, "0")}`;
  const d = new Date(`${iso}T00:00:00Z`);
  return !isNaN(d) && d.toISOString().slice(0, 10) === iso ? iso : null; // rejects 31/02
};
