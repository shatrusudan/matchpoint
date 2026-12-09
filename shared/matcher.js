// Cross-border matching engine. Pure functions, no I/O.
// Used by the web app (demo mode) and by Cloud Functions (live mode).
//
// Inputs:
//   documents:    [{ id, docType: 'INVOICE'|'RECEIPT', vendor, date: 'YYYY-MM-DD', amount, currency, taxId? }]
//   transactions: [{ id, date, description, amount, currency }]   // amount = settled amount in account currency
//   getRate(from, to, date) -> number   // mid-market rate, synchronous (prefetch with collectRatePairs)
//   overrides:    { [transactionId]: { status: 'MATCHED'|'REJECTED', documentId? } }

export const CONFIG = {
  weights: { amount: 50, vendor: 30, date: 20 },
  amountFullWithin: 0.01, // ≤1% off mid-market -> full amount points
  amountZeroAt: 0.06, // ≥6% off -> zero amount points
  settleGraceDays: 3, // card charges usually settle 0–3 days after the invoice date
  datePenaltyPerDay: 4,
  windowBefore: 5, // candidate window: transaction up to 5 days before the document…
  windowAfter: 8, // …or up to 8 days after
  matchedAt: 85,
  reviewAt: 50,
  highFeeAt: 0.04, // flag implied FX fee above 4%
};

// Known bank-statement descriptors -> canonical vendor. Extend freely.
export const VENDOR_ALIASES = {
  amzn: 'amazon',
  'amazon web services': 'aws',
  'amazon web svcs': 'aws',
  'aws emea': 'aws',
  'goog': 'google',
  'google cloud': 'google',
  'gsuite': 'google',
  'msft': 'microsoft',
  'fb': 'meta',
  'facebk': 'meta',
  'sq': 'square',
};

const STOP_WORDS = new Set([
  'llc', 'inc', 'ltd', 'limited', 'gmbh', 'sa', 'de', 'cv', 'sarl', 'bv', 'plc', 'pvt', 'private',
  'co', 'corp', 'corporation', 'company', 'the', 'services', 'svcs', 'mktp', 'marketplace', 'com',
  'www', 'pos', 'technologies', 'technology', 'holdings', 'group', 'operations', 'labs', 'purchase', 'card', 'debit', 'credit', 'intl', 'international', 'payment', 'us', 'usa',
]);

export function normalizeVendor(raw = '') {
  let s = String(raw).toLowerCase();
  s = s.replace(/https?:\/\//g, ' ').replace(/\.(com|net|io|co|in|mx)\b/g, ' ');
  s = s.replace(/[*#/\\.,()_\-:]/g, ' ');
  s = s.split(' ').filter((t) => !/\d/.test(t)).join(' '); // drop reference codes like 2K4LP9, T03XQ
  s = s.replace(/\s+/g, ' ').trim();
  for (const [alias, canon] of Object.entries(VENDOR_ALIASES)) {
    const re = new RegExp(`(^|\\s)${alias}(\\s|$)`);
    if (re.test(s)) s = s.replace(re, ` ${canon} `);
  }
  const tokens = s.split(' ').filter((t) => t && !STOP_WORDS.has(t) && t.length > 2);
  return [...new Set(tokens)].join(' ');
}

function levenshtein(a, b) {
  if (a === b) return 0;
  const m = a.length, n = b.length;
  if (!m) return n;
  if (!n) return m;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[n];
}

// 0..1 similarity: best of token overlap, prefix containment and edit distance.
export function vendorSimilarity(a, b) {
  const na = normalizeVendor(a), nb = normalizeVendor(b);
  if (!na || !nb) return 0;
  if (na === nb) return 1;
  const ta = new Set(na.split(' ')), tb = new Set(nb.split(' '));
  const inter = [...ta].filter((t) => tb.has(t)).length;
  const overlap = inter / Math.min(ta.size, tb.size); // "aws" vs "aws emea ireland" -> 1
  const lev = 1 - levenshtein(na, nb) / Math.max(na.length, nb.length);
  const first = na.split(' ')[0], firstB = nb.split(' ')[0];
  // Same leading brand word ("microsoft azure" vs "microsoft ireland operations") is a strong signal.
  const prefix = first === firstB && first.length >= 3 ? 0.9
    : first.length >= 4 && (firstB.startsWith(first) || first.startsWith(firstB)) ? 0.8 : 0;
  return Math.max(overlap, lev, prefix);
}

export function daysBetween(a, b) {
  return Math.round((Date.parse(b) - Date.parse(a)) / 86400000);
}

function amountPoints(diffRatio, c = CONFIG) {
  const d = Math.abs(diffRatio);
  if (d <= c.amountFullWithin) return c.weights.amount;
  if (d >= c.amountZeroAt) return 0;
  return c.weights.amount * (1 - (d - c.amountFullWithin) / (c.amountZeroAt - c.amountFullWithin));
}

function datePoints(delta, c = CONFIG) {
  let off = 0;
  if (delta < 0) off = -delta;
  else if (delta > c.settleGraceDays) off = delta - c.settleGraceDays;
  return Math.max(0, c.weights.date - c.datePenaltyPerDay * off);
}

export function statusFor(score, c = CONFIG) {
  if (score >= c.matchedAt) return 'MATCHED';
  if (score >= c.reviewAt) return 'REVIEW';
  return 'UNMATCHED';
}

// Key for an (invoice vendor, bank descriptor) pair, used for learned/LLM vendor hints.
export const hintKey = (vendor, descriptor) => `${normalizeVendor(vendor)}|${normalizeVendor(descriptor)}`;

// Pairs where amount and date line up but the names look different: worth asking Gemini
// "is 'XYZ*PAYPAL 4402' the same merchant as 'Acme Digital GmbH'?"
export function ambiguousVendorPairs(documents, transactions, getRate, c = CONFIG) {
  const out = new Map();
  for (const d of documents) for (const t of transactions) {
    const s = scorePair(d, t, getRate, c);
    if (s && s.parts.amount >= c.weights.amount * 0.5 && s.vendorSimilarity < 0.7) {
      out.set(hintKey(d.vendor, t.description), { key: hintKey(d.vendor, t.description), vendor: d.vendor, descriptor: t.description });
    }
  }
  return [...out.values()];
}

// Score one document against one transaction. Returns null if outside the candidate window.
// c.vendorHints: { [hintKey]: 0..1 } overrides string similarity (from Gemini or past manual approvals).
export function scorePair(doc, txn, getRate, c = CONFIG) {
  const delta = daysBetween(doc.date, txn.date);
  if (delta < -c.windowBefore || delta > c.windowAfter) return null;
  const rate = doc.currency === txn.currency ? 1 : getRate(doc.currency, txn.currency, doc.date);
  if (!rate) return null;
  const expected = doc.amount * rate; // what the charge "should" be at mid-market
  const impliedFee = txn.amount / expected - 1; // + means bank charged more than mid-market
  const hint = c.vendorHints?.[hintKey(doc.vendor, txn.description)];
  const vSim = hint != null ? Math.max(hint, vendorSimilarity(doc.vendor, txn.description)) : vendorSimilarity(doc.vendor, txn.description);
  const parts = {
    amount: amountPoints(impliedFee, c),
    vendor: c.weights.vendor * vSim,
    date: datePoints(delta, c),
  };
  const score = Math.round(parts.amount + parts.vendor + parts.date);
  return {
    documentId: doc.id,
    transactionId: txn.id,
    score,
    parts: { amount: Math.round(parts.amount), vendor: Math.round(parts.vendor), date: Math.round(parts.date) },
    rate,
    expectedAmount: round2(expected),
    impliedFee: round4(impliedFee),
    feeAmount: round2(txn.amount - expected), // in transaction currency
    vendorSimilarity: round2(vSim),
    vendorHint: hint != null,
    daysApart: delta,
  };
}

// Every (from,to,date) pair the matcher may ask for, so callers can prefetch rates.
export function collectRatePairs(documents, transactions) {
  const pairs = new Map();
  for (const d of documents) {
    for (const t of transactions) {
      if (d.currency === t.currency) continue;
      const key = `${d.currency}>${t.currency}@${d.date}`;
      pairs.set(key, { from: d.currency, to: t.currency, date: d.date });
    }
  }
  return [...pairs.values()];
}

// Full reconciliation: one-to-one greedy assignment on best score, then flags.
export function reconcile({ documents, transactions, getRate, overrides = {}, vendorHints, config = CONFIG }) {
  const docsById = Object.fromEntries(documents.map((d) => [d.id, d]));
  // Learn from manual approvals: an approved (vendor, descriptor) pair counts as a perfect vendor match next time.
  const learned = {};
  for (const [txnId, o] of Object.entries(overrides)) {
    const t = transactions.find((x) => x.id === txnId);
    if (o.status === 'MATCHED' && t && docsById[o.documentId]) learned[hintKey(docsById[o.documentId].vendor, t.description)] = 1;
  }
  const c = { ...config, vendorHints: { ...learned, ...(vendorHints || {}) } };
  const usedDocs = new Set();
  const usedTxns = new Set();
  const results = [];

  // 1) Manual overrides win.
  for (const [txnId, o] of Object.entries(overrides)) {
    const txn = transactions.find((t) => t.id === txnId);
    if (!txn) continue;
    usedTxns.add(txnId);
    if (o.status === 'MATCHED' && o.documentId && docsById[o.documentId]) {
      usedDocs.add(o.documentId);
      const s = scorePair(docsById[o.documentId], txn, getRate, { ...c, windowBefore: 999, windowAfter: 999 });
      results.push({ ...(s || { documentId: o.documentId, transactionId: txnId }), status: 'MATCHED', manual: true, flags: [] });
    } else {
      results.push({ documentId: null, transactionId: txnId, score: 0, status: 'REJECTED', manual: true, flags: [] });
    }
  }

  // 2) Score all remaining candidate pairs, assign best-first.
  const candidates = [];
  for (const t of transactions) {
    if (usedTxns.has(t.id)) continue;
    for (const d of documents) {
      if (usedDocs.has(d.id)) continue;
      const s = scorePair(d, t, getRate, c);
      if (s && s.score >= c.reviewAt) candidates.push(s);
    }
  }
  candidates.sort((a, b) => b.score - a.score);
  for (const s of candidates) {
    if (usedDocs.has(s.documentId) || usedTxns.has(s.transactionId)) continue;
    usedDocs.add(s.documentId);
    usedTxns.add(s.transactionId);
    results.push({ ...s, status: statusFor(s.score, c), manual: false, flags: [] });
  }

  // 3) Leftover transactions: missing receipt (or likely duplicate charge).
  for (const t of transactions) {
    if (usedTxns.has(t.id)) continue;
    const twin = transactions.find(
      (o) => o.id !== t.id && o.currency === t.currency && Math.abs(o.amount - t.amount) < 0.01 &&
        Math.abs(daysBetween(o.date, t.date)) <= 3 && vendorSimilarity(o.description, t.description) > 0.8,
    );
    results.push({
      documentId: null, transactionId: t.id, score: 0, status: 'UNMATCHED', manual: false,
      flags: [twin ? 'POSSIBLE_DUPLICATE_CHARGE' : 'MISSING_DOCUMENT'],
    });
  }
  // 4) Leftover documents: invoice with no payment seen yet.
  for (const d of documents) {
    if (usedDocs.has(d.id)) continue;
    results.push({ documentId: d.id, transactionId: null, score: 0, status: 'UNMATCHED', manual: false, flags: ['NO_PAYMENT_FOUND'] });
  }

  for (const r of results) {
    if (r.impliedFee != null && r.impliedFee > c.highFeeAt && r.status !== 'REJECTED') r.flags.push('HIGH_FX_FEE');
    r.id = `${r.transactionId || 'none'}__${r.documentId || 'none'}`;
  }
  return results;
}

// Dashboard KPIs. toBase(amount, currency, date) converts to the reporting currency.
export function summarize(results, { documents, transactions, toBase }) {
  const txById = Object.fromEntries(transactions.map((t) => [t.id, t]));
  const docById = Object.fromEntries(documents.map((d) => [d.id, d]));
  let volume = 0, fees = 0;
  for (const t of transactions) volume += toBase(t.amount, t.currency, t.date);
  for (const r of results) {
    if (r.feeAmount > 0 && r.status !== 'REJECTED' && r.transactionId) {
      const t = txById[r.transactionId];
      fees += toBase(r.feeAmount, t.currency, t.date);
    }
  }
  const withTxn = results.filter((r) => r.transactionId);
  const auto = withTxn.filter((r) => r.status === 'MATCHED' && !r.manual).length;
  return {
    volume: round2(volume),
    autoMatchedPct: withTxn.length ? Math.round((auto / withTxn.length) * 100) : 0,
    fxFees: round2(fees),
    exceptions: results.filter((r) => r.status === 'REVIEW' || r.status === 'UNMATCHED').length,
    counts: { documents: Object.keys(docById).length, transactions: transactions.length },
  };
}

function round2(n) { return Math.round(n * 100) / 100; }
function round4(n) { return Math.round(n * 10000) / 10000; }
