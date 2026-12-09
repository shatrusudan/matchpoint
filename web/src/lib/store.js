// Data layer with two backends:
//   DEMO (default): everything in the browser, pinned demo FX rates, simulated WhatsApp/email feed.
//   LIVE (VITE_FIREBASE_PROJECT_ID set): Firestore + Storage; Cloud Functions run Gemini extraction,
//        matching (ECB rates) and real Twilio/Resend alerts. The browser just listens.
import { useEffect, useMemo, useRef, useState } from 'react';
import { reconcile, summarize, collectRatePairs } from '@shared/matcher.js';
import { fallbackRate } from '@shared/fx.js';
import { alertsFor } from '@shared/notify.js';
import { SAMPLE_DOCUMENTS, SAMPLE_TRANSACTIONS, BASE_CCY } from '@shared/sampleData.js';
import { firebaseEnabled, getFirebase } from './firebase.js';

const LS_KEY = 'matchpoint-demo-v1';
const demoRate = (from, to) => fallbackRate(from, to);
const toBase = (amount, ccy) => amount * (fallbackRate(ccy, BASE_CCY) ?? 0);

export const MODE = firebaseEnabled ? 'live' : 'demo';

export function useReconciliation() {
  return firebaseEnabled ? useLive() : useDemo();
}

// ---------------- DEMO ----------------
function useDemo() {
  const [state, setState] = useState(() => {
    try { return JSON.parse(localStorage.getItem(LS_KEY)) || empty(); } catch { return empty(); }
  });
  const [files, setFiles] = useState({}); // docId -> { url, type } (object URLs, not persisted)
  const [alerts, setAlerts] = useState([]);
  const prevResults = useRef({});

  useEffect(() => { localStorage.setItem(LS_KEY, JSON.stringify(state)); }, [state]);

  const results = useMemo(
    () => reconcile({ documents: state.documents, transactions: state.transactions, getRate: demoRate, overrides: state.overrides }),
    [state],
  );

  // Simulated notification feed: diff against previous results.
  useEffect(() => {
    const docById = Object.fromEntries(state.documents.map((d) => [d.id, d]));
    const txnById = Object.fromEntries(state.transactions.map((t) => [t.id, t]));
    const next = {};
    const fresh = [];
    for (const r of results) {
      const key = r.transactionId || r.id;
      next[key] = r;
      for (const a of alertsFor(r, prevResults.current[key], { docById, txnById, dashboardUrl: location.origin })) {
        fresh.push({ ...a, at: new Date().toISOString(), channel: a.severity === 'high' ? 'whatsapp' : 'email' });
      }
    }
    prevResults.current = next;
    if (fresh.length) setAlerts((xs) => [...fresh, ...xs].slice(0, 50));
  }, [results, state.documents, state.transactions]);

  const kpis = useMemo(() => summarize(results, { ...state, toBase }), [results, state]);

  const actions = {
    loadSample: () => setState({ documents: SAMPLE_DOCUMENTS.map((d) => ({ ...d, source: 'sample' })), transactions: SAMPLE_TRANSACTIONS.map((t) => ({ ...t, source: 'sample' })), overrides: {} }),
    reset: () => { setState(empty()); setAlerts([]); prevResults.current = {}; },
    addTransactions: (txns) => setState((s) => ({ ...s, transactions: [...s.transactions, ...txns] })),
    addDocument: (doc, file) => {
      if (file) setFiles((f) => ({ ...f, [doc.id]: { url: URL.createObjectURL(file), type: file.type } }));
      setState((s) => ({ ...s, documents: [...s.documents, doc] }));
    },
    override: (transactionId, o) => setState((s) => {
      const overrides = { ...s.overrides };
      if (o) overrides[transactionId] = o; else delete overrides[transactionId];
      return { ...s, overrides };
    }),
  };

  return { mode: 'demo', ...state, results, kpis, alerts, files, actions, ready: true };
}

const empty = () => ({ documents: [], transactions: [], overrides: {} });

// ---------------- LIVE (Firebase) ----------------
function useLive() {
  const [data, setData] = useState({ documents: [], transactions: [], overrides: {}, matches: [], alerts: [] });
  const [ready, setReady] = useState(false);
  const fbRef = useRef(null);

  useEffect(() => {
    let unsubs = [];
    let cancelled = false;
    (async () => {
      const fb = await getFirebase();
      if (cancelled) return;
      fbRef.current = fb;
      const { db, collection, onSnapshot, query, orderBy, limit } = fb;
      const sub = (name, map, q) => unsubs.push(onSnapshot(q || collection(db, name), (snap) => {
        setData((d) => ({ ...d, [name]: map(snap.docs.map((x) => ({ id: x.id, ...x.data() }))) }));
        setReady(true);
      }));
      sub('documents', (xs) => xs);
      sub('transactions', (xs) => xs);
      sub('matches', (xs) => xs);
      sub('overrides', (xs) => Object.fromEntries(xs.map((o) => [o.id, o])));
      sub('alerts', (xs) => xs, query(collection(db, 'alerts'), orderBy('at', 'desc'), limit(50)));
    })();
    return () => { cancelled = true; unsubs.forEach((u) => u()); };
  }, []);

  const results = data.matches.filter((m) => m.status);
  const kpis = useMemo(() => summarize(results, { documents: data.documents, transactions: data.transactions, toBase }), [data]);
  const files = Object.fromEntries(data.documents.filter((d) => d.fileUrl).map((d) => [d.id, { url: d.fileUrl, type: d.mimeType }]));

  const withFb = (fn) => async (...args) => fn(fbRef.current || (await getFirebase()), ...args);
  const actions = {
    loadSample: withFb(async ({ db, writeBatch, doc }) => {
      const batch = writeBatch(db);
      for (const d of SAMPLE_DOCUMENTS) batch.set(doc(db, 'documents', d.id), { ...d, source: 'sample' });
      for (const t of SAMPLE_TRANSACTIONS) batch.set(doc(db, 'transactions', t.id), { ...t, source: 'sample' });
      // Pin the demo story's FX rates so the live functions reproduce the same scores.
      for (const p of collectRatePairs(SAMPLE_DOCUMENTS, SAMPLE_TRANSACTIONS)) {
        batch.set(doc(db, 'fxRates', `${p.from}_${p.to}_${p.date}`), { rate: fallbackRate(p.from, p.to), source: 'demo-pinned' });
      }
      await batch.commit();
    }),
    reset: withFb(async ({ db, collection, getDocs, writeBatch }) => {
      for (const name of ['documents', 'transactions', 'overrides', 'matches', 'alerts']) {
        const snap = await getDocs(collection(db, name));
        const batch = writeBatch(db);
        snap.docs.forEach((d) => batch.delete(d.ref));
        await batch.commit();
      }
    }),
    addTransactions: withFb(async ({ db, writeBatch, doc }, txns) => {
      const batch = writeBatch(db);
      txns.forEach((t) => batch.set(doc(db, 'transactions', t.id), t));
      await batch.commit();
    }),
    // In live mode, uploads go to Storage; the onObjectFinalized function extracts with Gemini.
    uploadFile: withFb(async ({ storage, ref, uploadBytes }, file) => {
      const id = `up-${Date.now()}`;
      await uploadBytes(ref(storage, `uploads/${id}-${file.name}`), file, { contentType: file.type, customMetadata: { docId: id } });
      return id;
    }),
    addDocument: withFb(async ({ db, doc, setDoc }, d) => setDoc(doc(db, 'documents', d.id), d)),
    override: withFb(async ({ db, doc, setDoc, deleteDoc }, transactionId, o) =>
      o ? setDoc(doc(db, 'overrides', transactionId), o) : deleteDoc(doc(db, 'overrides', transactionId))),
  };

  return { mode: 'live', ...data, results, kpis, files, actions, ready };
}
