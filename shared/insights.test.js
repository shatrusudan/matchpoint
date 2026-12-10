import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reconcile, summarize } from './matcher.js';
import { fallbackRate } from './fx.js';
import { SAMPLE_DOCUMENTS as documents, SAMPLE_TRANSACTIONS as transactions, BASE_CCY } from './sampleData.js';
import { buildView, handleCommand, feeReport, explain, reportRows } from './insights.js';

const getRate = (f, t) => fallbackRate(f, t);
const results = reconcile({ documents, transactions, getRate });
const view = buildView({ documents, transactions, results });
const kpis = summarize(results, { documents, transactions, toBase: (a, c) => a * fallbackRate(c, BASE_CCY) });
const ask = (t) => handleCommand(t, { view, kpis, baseCcy: BASE_CCY });

test('report / missing / review / fees', () => {
  assert.match(ask('report').reply, /58% auto-matched, 6 open exceptions/);
  const missing = ask("what's missing?").reply;
  assert.match(missing, /txn-09: SLACK/);
  assert.match(missing, /possible duplicate/);
  assert.match(ask('Review').reply, /txn-03: Figma/);
  assert.match(ask('fees').reply, /Microsoft Ireland Operations Ltd: 5.5%/);
  assert.match(ask('hello').reply, /commands/);
  assert.match(ask('blah').reply, /didn't get that/);
});

test('why explains the score', () => {
  const r = ask('why txn-03').reply;
  assert.match(r, /Score 58\/100 = amount 8\/50 \+ vendor 30\/30 \+ date 20\/20/);
  assert.match(r, /paid 5.2% more/);
  assert.match(explain(view, 'nope'), /No item/);
});

test('approve / reject return actions', () => {
  assert.deepEqual(ask('approve txn-03').action, { transactionId: 'txn-03', override: { status: 'MATCHED', documentId: 'doc-figma' } });
  assert.deepEqual(ask('reject txn-12').action, { transactionId: 'txn-12', override: { status: 'REJECTED' } });
  assert.equal(ask('approve txn-09').action, undefined); // nothing to approve against
});

test('fee report + sheet rows', () => {
  assert.equal(feeReport(view, 2)[0].vendor, 'Microsoft Ireland Operations Ltd');
  assert.equal(reportRows(view).length, results.length);
});
