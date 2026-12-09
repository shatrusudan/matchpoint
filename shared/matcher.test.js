import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reconcile, summarize, normalizeVendor, vendorSimilarity, scorePair } from './matcher.js';
import { fallbackRate } from './fx.js';
import { SAMPLE_DOCUMENTS as D, SAMPLE_TRANSACTIONS as T, BASE_CCY } from './sampleData.js';

const getRate = (f, t) => fallbackRate(f, t);
const run = () => reconcile({ documents: D, transactions: T, getRate });
const byTxn = (rs, id) => rs.find((r) => r.transactionId === id);

test('vendor normalization handles bank descriptors', () => {
  assert.equal(normalizeVendor('AMZN MKTP US*2K4LP9'), 'amazon');
  assert.equal(normalizeVendor('Amazon.com Services LLC'), 'amazon');
  assert.ok(vendorSimilarity('AWS EMEA aws.amazon.co LU', 'Amazon Web Services EMEA SARL') >= 0.9);
  assert.ok(vendorSimilarity('MSFT *AZURE', 'Microsoft Ireland Operations Ltd') >= 0.9);
  assert.ok(vendorSimilarity('SLACK T03XQ DUBLIN', 'Zoom Video Communications') < 0.5);
});

test('seed story produces the intended statuses', () => {
  const rs = run();
  const expect = {
    'txn-01': ['MATCHED', 'doc-amazon'], 'txn-02': ['MATCHED', 'doc-aws'], 'txn-03': ['REVIEW', 'doc-figma'],
    'txn-04': ['MATCHED', 'doc-notion'], 'txn-05': ['MATCHED', 'doc-gcloud'], 'txn-06': ['REVIEW', 'doc-wework'],
    'txn-07': ['MATCHED', 'doc-canva'], 'txn-08': ['MATCHED', 'doc-bluedart'], 'txn-09': ['UNMATCHED', null],
    'txn-12': ['REVIEW', 'doc-microsoft'],
  };
  for (const [id, [status, doc]] of Object.entries(expect)) {
    const r = byTxn(rs, id);
    assert.equal(r.status, status, `${id} status (score ${r.score})`);
    assert.equal(r.documentId, doc, `${id} doc`);
  }
  // Duplicate Linear charge: exactly one matched, the other flagged.
  const lin = [byTxn(rs, 'txn-10'), byTxn(rs, 'txn-11')];
  assert.equal(lin.filter((r) => r.documentId === 'doc-linear').length, 1);
  assert.ok(lin.some((r) => r.flags.includes('POSSIBLE_DUPLICATE_CHARGE')));
  assert.ok(byTxn(rs, 'txn-03').flags.includes('HIGH_FX_FEE'));
  assert.ok(byTxn(rs, 'txn-12').flags.includes('HIGH_FX_FEE'));
  assert.ok(byTxn(rs, 'txn-09').flags.includes('MISSING_DOCUMENT'));
  assert.ok(rs.find((r) => r.documentId === 'doc-zoom' && !r.transactionId).flags.includes('NO_PAYMENT_FOUND'));
});

test('one-to-one: a document is never matched twice', () => {
  const rs = run();
  const docs = rs.filter((r) => r.documentId && r.transactionId).map((r) => r.documentId);
  assert.equal(new Set(docs).size, docs.length);
});

test('manual override beats the algorithm', () => {
  const rs = reconcile({ documents: D, transactions: T, getRate, overrides: { 'txn-03': { status: 'REJECTED' } } });
  assert.equal(byTxn(rs, 'txn-03').status, 'REJECTED');
  assert.ok(rs.find((r) => r.documentId === 'doc-figma' && !r.transactionId));
});

test('outside the date window is not a candidate', () => {
  const s = scorePair({ ...D[0], date: '2026-10-01' }, T[0], getRate);
  assert.equal(s, null);
});

test('summary KPIs', () => {
  const rs = run();
  const k = summarize(rs, { documents: D, transactions: T, toBase: (a, c) => a * fallbackRate(c, BASE_CCY) });
  assert.ok(k.volume > 1000 && k.fxFees > 0 && k.exceptions >= 5);
  console.log('KPIs', k);
  for (const r of rs) console.log(r.status.padEnd(9), String(r.score).padStart(3), (r.transactionId||'-').padEnd(7), (r.documentId||'-').padEnd(14), r.impliedFee ?? '', r.flags.join(','));
});

test('vendor hints (e.g. from Gemini) rescue an unrecognizable descriptor', async () => {
  const { hintKey, ambiguousVendorPairs } = await import('./matcher.js');
  const docs = [{ id: 'd', vendor: 'Acme Digital GmbH', date: '2026-11-10', amount: 100, currency: 'EUR' }];
  const txns = [{ id: 't', description: 'PAYPAL *XYZSOFT 4402', date: '2026-11-11', amount: 100 * fallbackRate('EUR', 'INR') * 1.02, currency: 'INR' }];
  const before = reconcile({ documents: docs, transactions: txns, getRate });
  assert.notEqual(before.find((r) => r.transactionId === 't').status, 'MATCHED');
  const amb = ambiguousVendorPairs(docs, txns, getRate);
  assert.equal(amb.length, 1);
  const after = reconcile({ documents: docs, transactions: txns, getRate, vendorHints: { [hintKey('Acme Digital GmbH', 'PAYPAL *XYZSOFT 4402')]: 1 } });
  const r = after.find((x) => x.transactionId === 't');
  assert.equal(r.status, 'MATCHED');
  assert.equal(r.vendorHint, true);
});

test('a manual approval teaches the matcher for next month', async () => {
  const docs = [
    { id: 'd1', vendor: 'Acme Digital GmbH', date: '2026-10-10', amount: 100, currency: 'EUR' },
    { id: 'd2', vendor: 'Acme Digital GmbH', date: '2026-11-10', amount: 100, currency: 'EUR' },
  ];
  const amt = 100 * fallbackRate('EUR', 'INR') * 1.02;
  const txns = [
    { id: 't1', description: 'PAYPAL *XYZSOFT 4402', date: '2026-10-11', amount: amt, currency: 'INR' },
    { id: 't2', description: 'PAYPAL *XYZSOFT 9917', date: '2026-11-11', amount: amt, currency: 'INR' },
  ];
  const rs = reconcile({ documents: docs, transactions: txns, getRate, overrides: { t1: { status: 'MATCHED', documentId: 'd1' } } });
  assert.equal(rs.find((r) => r.transactionId === 't2').status, 'MATCHED');
});
