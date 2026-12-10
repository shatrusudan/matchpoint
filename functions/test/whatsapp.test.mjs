import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseMetaStatuses, parseMetaWebhook, toWaId } from '../whatsapp.js';

const statusBody = { entry: [{ changes: [{ value: { statuses: [
  { id: 'wamid.A', status: 'failed', recipient_id: '5215512345678', timestamp: '1',
    errors: [{ code: 131030, title: 'Recipient not in allowed list', message: 'x', error_data: { details: 'add it' } }] },
  { id: 'wamid.B', status: 'delivered', recipient_id: '5215512345678', timestamp: '2' },
] } }] }] };

test('parseMetaStatuses flattens delivery receipts with errors', () => {
  const s = parseMetaStatuses(statusBody);
  assert.equal(s.length, 2);
  assert.deepEqual(s[0].errors, [{ code: 131030, title: 'Recipient not in allowed list', message: 'x', details: 'add it' }]);
  assert.equal(s[1].status, 'delivered');
  assert.deepEqual(s[1].errors, []);
});

test('status-only webhooks yield no inbound messages', () => {
  assert.deepEqual(parseMetaWebhook(statusBody), []);
  assert.deepEqual(parseMetaStatuses({}), []);
});

test('toWaId strips the Mexican mobile 1', () => {
  assert.equal(toWaId('5215512345678'), '525512345678');
  assert.equal(toWaId('+52 55 1234 5678'), '525512345678');
});
