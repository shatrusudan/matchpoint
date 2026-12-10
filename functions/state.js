// Loads the current reconciliation state from Firestore for read-side features
// (WhatsApp commands, MCP server, Sheets report, weekly summary).
import { getFirestore } from 'firebase-admin/firestore';
import { summarize } from './shared/matcher.js';
import { createRateService } from './shared/fx.js';
import { buildView } from './shared/insights.js';
import { BASE_CCY } from './shared/sampleData.js';

export const fxCache = {
  get: async (k) => (await getFirestore().collection('fxRates').doc(k).get()).data()?.rate,
  set: (k, rate) => getFirestore().collection('fxRates').doc(k).set({ rate, source: 'ecb', at: new Date().toISOString() }),
};

export async function loadState() {
  const db = getFirestore();
  const [docs, txns, matches] = await Promise.all(['documents', 'transactions', 'matches'].map((c) => db.collection(c).get()));
  const documents = docs.docs.map((d) => ({ id: d.id, ...d.data() }));
  const transactions = txns.docs.map((d) => ({ id: d.id, ...d.data() }));
  const results = matches.docs.map((d) => d.data()).filter((r) => r.status);
  const fx = createRateService({ cache: fxCache });
  await fx.prefetch(transactions.filter((t) => t.currency !== BASE_CCY).map((t) => ({ from: t.currency, to: BASE_CCY, date: t.date })));
  const kpis = summarize(results, { documents, transactions, toBase: (a, ccy, date) => a * (fx.getRate(ccy, BASE_CCY, date) || 0) });
  return { documents, transactions, results, view: buildView({ documents, transactions, results }), kpis, baseCcy: BASE_CCY };
}

// Manual decision, same shape the dashboard writes. Triggers reconcileOnOverride.
export async function setOverride(transactionId, override, by) {
  const ref = getFirestore().collection('overrides').doc(transactionId);
  if (override) await ref.set({ ...override, by, at: new Date().toISOString() });
  else await ref.delete();
}
