import { useEffect, useMemo, useState } from 'react';
import { useReconciliation } from './lib/store.js';
import Kpis from './components/Kpis.jsx';
import Ingest from './components/Ingest.jsx';
import ReconTable from './components/ReconTable.jsx';
import Drawer from './components/Drawer.jsx';
import AlertFeed from './components/AlertFeed.jsx';

export default function App() {
  const s = useReconciliation();
  const [filter, setFilter] = useState('ALL');
  const [selected, setSelected] = useState(() => readHash());
  const [toast, setToast] = useState(null);

  // Deep links from WhatsApp/email: #/item/<resultId>
  useEffect(() => {
    const on = () => setSelected(readHash());
    window.addEventListener('hashchange', on);
    return () => window.removeEventListener('hashchange', on);
  }, []);
  useEffect(() => {
    const onKey = (e) => e.key === 'Escape' && open(null);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  const open = (id) => { location.hash = id ? `/item/${encodeURIComponent(id)}` : ''; setSelected(id); };

  const rows = useMemo(() => {
    const docById = Object.fromEntries(s.documents.map((d) => [d.id, d]));
    const txnById = Object.fromEntries(s.transactions.map((t) => [t.id, t]));
    return s.results.map((r) => {
      const doc = r.documentId ? docById[r.documentId] : null;
      const txn = r.transactionId ? txnById[r.transactionId] : null;
      return { ...r, doc, txn, date: txn?.date || doc?.date, ref: r.transactionId || r.documentId };
    });
  }, [s.results, s.documents, s.transactions]);

  // Results ids change when a match changes; fall back to the row for the same transaction.
  const current = rows.find((r) => r.id === selected) || rows.find((r) => selected && r.transactionId && selected.startsWith(`${r.transactionId}__`));

  const showToast = (text, kind = 'ok') => { setToast({ text, kind }); setTimeout(() => setToast(null), 4000); };

  return (
    <div className="mx-auto max-w-7xl space-y-4 p-4 lg:p-6">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-slate-900">MatchPoint <span className="font-normal text-slate-400">· cross-border invoice & receipt matcher</span></h1>
          <p className="text-xs text-slate-500">Gemini reads the documents, FX-aware fuzzy matching pairs them with bank charges, and exceptions go to WhatsApp and email.</p>
        </div>
        <span className={`rounded-full px-3 py-1 text-xs font-semibold ${s.mode === 'live' ? 'bg-emerald-100 text-emerald-800' : 'bg-slate-200 text-slate-700'}`}>
          {s.mode === 'live' ? 'LIVE · Firebase' : 'DEMO · offline, pinned FX rates'}
        </span>
      </header>

      <Kpis kpis={s.kpis} />
      <Ingest mode={s.mode} actions={s.actions} onToast={showToast} />

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[1fr_320px]">
        <ReconTable rows={rows} filter={filter} setFilter={setFilter} onSelect={open} selectedId={current?.id} />
        <AlertFeed alerts={s.alerts} mode={s.mode} onOpen={open} view={rows} kpis={s.kpis}
          onAction={(txnId, o) => s.actions.override(txnId, o)} />
      </div>

      {current && (
        <Drawer key={current.id} row={current} file={current.doc && s.files[current.doc.id]} documents={s.documents}
          onClose={() => open(null)} onOverride={(txnId, o) => { s.actions.override(txnId, o); showToast(o ? `Marked ${o.status.toLowerCase()}` : 'Decision undone'); }} />
      )}

      {toast && (
        <div className={`fixed bottom-4 left-1/2 z-50 -translate-x-1/2 rounded-lg px-4 py-2 text-sm text-white shadow-lg ${toast.kind === 'error' ? 'bg-rose-600' : 'bg-slate-900'}`}>{toast.text}</div>
      )}
    </div>
  );
}

const readHash = () => {
  const m = location.hash.match(/^#\/item\/(.+)$/);
  return m ? decodeURIComponent(m[1]) : null;
};
