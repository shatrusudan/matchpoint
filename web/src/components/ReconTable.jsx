import { money, pct, STATUS_STYLE, FLAG_LABEL } from '../lib/format.js';
import { downloadReport } from '../lib/export.js';

const FILTERS = ['ALL', 'REVIEW', 'UNMATCHED', 'MATCHED'];
const ORDER = { REVIEW: 0, UNMATCHED: 1, MATCHED: 2, REJECTED: 3 };

export default function ReconTable({ rows, filter, setFilter, onSelect, selectedId }) {
  const counts = Object.fromEntries(FILTERS.map((f) => [f, f === 'ALL' ? rows.length : rows.filter((r) => r.status === f).length]));
  const shown = rows
    .filter((r) => filter === 'ALL' || r.status === filter)
    .sort((a, b) => ORDER[a.status] - ORDER[b.status] || (b.date || '').localeCompare(a.date || ''));

  return (
    <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm">
      <div className="flex flex-wrap items-center gap-1 border-b border-slate-200 p-2">
        {FILTERS.map((f) => (
          <button key={f} onClick={() => setFilter(f)}
            className={`rounded-lg px-3 py-1.5 text-xs font-medium ${filter === f ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-100'}`}>
            {f === 'ALL' ? 'All' : f[0] + f.slice(1).toLowerCase()} <span className="opacity-60">{counts[f]}</span>
          </button>
        ))}
        <button onClick={() => downloadReport(shown)} disabled={!shown.length}
          className="ml-auto rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40">
          Export CSV
        </button>
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="bg-slate-50 text-left text-xs uppercase tracking-wide text-slate-500">
            <tr>
              <th className="px-4 py-2">Date</th><th className="px-4 py-2">Vendor</th>
              <th className="px-4 py-2 text-right">Invoice</th><th className="px-4 py-2 text-right">Settled</th>
              <th className="px-4 py-2 text-right">FX rate · fee</th><th className="px-4 py-2 text-right">Score</th><th className="px-4 py-2">Status</th>
            </tr>
          </thead>
          <tbody>
            {shown.length === 0 && (
              <tr><td colSpan={7} className="px-4 py-12 text-center text-slate-400">No items yet. Load the sample data or drop a file above.</td></tr>
            )}
            {shown.map((r) => (
              <tr key={r.id} onClick={() => onSelect(r.id)}
                className={`cursor-pointer border-t border-slate-100 hover:bg-indigo-50/50 ${selectedId === r.id ? 'bg-indigo-50' : ''}`}>
                <td className="whitespace-nowrap px-4 py-2.5 tabular text-slate-600">{r.date}</td>
                <td className="px-4 py-2.5">
                  <div className="font-medium text-slate-900">{r.doc?.vendor || <span className="text-slate-400">no document</span>}</div>
                  <div className="text-xs text-slate-500">{r.txn?.description || <span className="italic">no bank charge</span>}</div>
                </td>
                <td className="whitespace-nowrap px-4 py-2.5 text-right tabular">{r.doc ? money(r.doc.amount, r.doc.currency) : '—'}</td>
                <td className="whitespace-nowrap px-4 py-2.5 text-right tabular">{r.txn ? money(r.txn.amount, r.txn.currency) : '—'}</td>
                <td className="whitespace-nowrap px-4 py-2.5 text-right tabular">
                  {r.rate && r.rate !== 1 ? <span className="text-slate-500">{r.rate.toFixed(r.rate < 10 ? 4 : 2)} · </span> : null}
                  <span className={r.flags?.includes('HIGH_FX_FEE') ? 'font-semibold text-rose-600' : ''}>{pct(r.impliedFee)}</span>
                </td>
                <td className="px-4 py-2.5 text-right"><ScoreBar score={r.score} /></td>
                <td className="px-4 py-2.5">
                  <span className={`inline-block rounded-full px-2 py-0.5 text-xs font-semibold ring-1 ${STATUS_STYLE[r.status]}`}>{r.status}{r.manual ? ' ✎' : ''}</span>
                  {r.flags?.map((f) => <span key={f} className="ml-1 inline-block rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-600">{FLAG_LABEL[f] || f}</span>)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function ScoreBar({ score }) {
  const color = score >= 85 ? 'bg-emerald-500' : score >= 50 ? 'bg-amber-500' : 'bg-rose-400';
  return (
    <div className="inline-flex items-center gap-2">
      <div className="h-1.5 w-14 rounded-full bg-slate-200"><div className={`h-1.5 rounded-full ${color}`} style={{ width: `${score}%` }} /></div>
      <span className="w-8 text-right tabular text-xs text-slate-700">{score}%</span>
    </div>
  );
}
