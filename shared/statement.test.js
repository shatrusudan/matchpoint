import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mapStatement, toIso, num } from './statement.js';

test('dates', () => {
  assert.equal(toIso('2026-11-05'), '2026-11-05');
  assert.equal(toIso('05/11/2026'), '2026-11-05'); // DD/MM
  assert.equal(toIso('11/25/2026'), '2026-11-25'); // MM/DD when DD/MM impossible
  assert.equal(toIso('05-11-26'), '2026-11-05');
  assert.equal(toIso('5 Nov 2026'), '2026-11-05');
  assert.equal(toIso('05-Nov-26'), '2026-11-05');
  assert.equal(toIso('Nov 5, 2026'), '2026-11-05');
  assert.equal(toIso('31/02/2026'), null);
  assert.equal(toIso('garbage'), null);
});

test('numbers', () => {
  assert.equal(num('1,371.42'), 1371.42);
  assert.equal(num('₹ 2,360.00'), 2360);
  assert.equal(num('(412.00)'), -412);
});

test('card statement with foreign columns picks the settled INR amount', () => {
  const t = mapStatement({
    fields: ['Txn Date', 'Narration', 'Foreign Amount', 'Foreign Currency', 'Billing Amount', 'Billing Currency'],
    rows: [{ 'Txn Date': '26/11/2026', Narration: 'ZOOM.US', 'Foreign Amount': '15.99', 'Foreign Currency': 'USD', 'Billing Amount': '1,371.42', 'Billing Currency': 'INR' }],
  }, { idPrefix: 't' });
  assert.deepEqual(t[0], { id: 't-0', date: '2026-11-26', description: 'ZOOM.US', amount: 1371.42, currency: 'INR', foreignAmount: 15.99, foreignCurrency: 'USD', source: 'csv' });
});

test('bank statement with debit/credit columns skips credits', () => {
  const t = mapStatement({
    fields: ['Date', 'Particulars', 'Withdrawal Amt', 'Deposit Amt'],
    rows: [
      { Date: '20/11/2026', Particulars: 'SLACK T03XQ', 'Withdrawal Amt': '7,450.00', 'Deposit Amt': '' },
      { Date: '21/11/2026', Particulars: 'CLIENT PAYMENT', 'Withdrawal Amt': '', 'Deposit Amt': '50,000.00' },
    ],
  }, { idPrefix: 'b' });
  assert.equal(t.length, 1);
  assert.equal(t[0].amount, 7450);
  assert.equal(t[0].currency, 'INR');
});

test('missing columns give a helpful error', () => {
  assert.throws(() => mapStatement({ fields: ['Foo', 'Bar'], rows: [] }), /Found: Foo, Bar/);
});
