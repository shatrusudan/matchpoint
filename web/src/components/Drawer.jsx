import { useState } from 'react';
import { money, pct, STATUS_STYLE, FLAG_LABEL } from '../lib/format.js';
import { CONFIG } from '@shared/matcher.js';

export default function Drawer({ row, file, documents, onClose, onOverride }) {
  const [pick, setPick] = useState('');
  if (!row) return null;
  const { doc, txn } = row;
  const fields = doc && (({ lineItems, note, source, ...rest }) => rest)(doc);

  return (
    <div className="fixed inset-0 z-40 flex justify-end bg-slate-900/30" onClick={onClose}>
      <aside className="flex h-full w-full max-w-3xl flex-col overflow-hidden bg-white shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <header className="flex items-start justify-between border-b border-slate-200 p-5">
          <div>
            <div className="flex items-center gap-2">
              <span className={`rounded-full px-2 py-0.5 text-xs font-semibold ring-1 ${STATUS_STYLE[row.status]}`}>{row.status}</span>
              {row.flags?.map((f) => <span key={f} className="rounded bg-slate-100 px-1.5 py-0.5 text-xs text-slate-600">{FLAG_LABEL[f] || f}</span>)}
            </div>
            <h2 className="mt-2 text-lg font-semibold">{doc?.vendor || txn?.description}</h2>
            {doc?.note && <p className="mt-1 text-xs text-indigo-700">Demo story: {doc.note}</p>}
          </div>
          <button onClick={onClose} className="rounded-lg px-2 text-2xl leading-none text-slate-400 hover:text-slate-700">×</button>
        </header>

        <div className="grid flex-1 grid-cols-1 gap-0 overflow-auto md:grid-cols-2">
          <section className="border-b border-slate-200 bg-slate-50 p-4 md:border-b-0 md:border-r">
            <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">Document</h3>
            {doc ? <Preview doc={doc} file={file} /> : <div className="rounded-lg border border-dashed border-slate-300 p-8 text-center text-sm text-slate-500">No invoice or receipt found for this charge.</div>}
          </section>

          <section className="space-y-5 p-4">
            {row.score > 0 && (
              <div>
                <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">Match score · {row.score}%</h3>
                <Part label="Amount (FX-adjusted)" v={row.parts?.amount} max={CONFIG.weights.amount} hint={`implied fee ${pct(row.impliedFee)}`} />
                <Part label="Vendor similarity" v={row.parts?.vendor} max={CONFIG.weights.vendor} hint={row.vendorHint ? 'confirmed by Gemini / past approval' : `${Math.round((row.vendorSimilarity || 0) * 100)}% similar`} />
                <Part label="Date proximity" v={row.parts?.date} max={CONFIG.weights.date} hint={`${row.daysApart} day(s) apart`} />
              </div>
            )}
            {txn && (
              <div>
                <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">Bank charge</h3>
                <dl className="grid grid-cols-2 gap-y-1 text-sm">
                  <dt className="text-slate-500">Descriptor</dt><dd className="font-mono text-xs">{txn.description}</dd>
                  <dt className="text-slate-500">Date</dt><dd>{txn.date}</dd>
                  <dt className="text-slate-500">Settled</dt><dd className="tabular">{money(txn.amount, txn.currency)}</dd>
                  {row.expectedAmount != null && <><dt className="text-slate-500">At mid-market</dt><dd className="tabular">{money(row.expectedAmount, txn.currency)}</dd></>}
                  {row.feeAmount != null && <><dt className="text-slate-500">FX fee paid</dt><dd className={`tabular ${row.flags?.includes('HIGH_FX_FEE') ? 'font-semibold text-rose-600' : ''}`}>{money(row.feeAmount, txn.currency)} ({pct(row.impliedFee)})</dd></>}
                </dl>
              </div>
            )}
            {fields && (
              <div>
                <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">Extracted fields (JSON)</h3>
                <pre className="overflow-auto rounded-lg bg-slate-900 p-3 text-xs text-emerald-200">{JSON.stringify(fields, null, 2)}</pre>
              </div>
            )}

            {txn && (
              <div className="space-y-2 border-t border-slate-200 pt-4">
                <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">Decision</h3>
                {row.manual ? (
                  <button onClick={() => onOverride(txn.id, null)} className="rounded-lg border border-slate-300 px-3 py-2 text-sm">Undo manual decision</button>
                ) : doc ? (
                  <div className="flex gap-2">
                    <button onClick={() => onOverride(txn.id, { status: 'MATCHED', documentId: doc.id })} className="flex-1 rounded-lg bg-emerald-600 px-3 py-2 text-sm font-semibold text-white hover:bg-emerald-500">Approve match</button>
                    <button onClick={() => onOverride(txn.id, { status: 'REJECTED' })} className="flex-1 rounded-lg bg-rose-600 px-3 py-2 text-sm font-semibold text-white hover:bg-rose-500">Reject</button>
                  </div>
                ) : (
                  <div className="flex gap-2">
                    <select value={pick} onChange={(e) => setPick(e.target.value)} className="flex-1 rounded-lg border border-slate-300 px-2 py-2 text-sm">
                      <option value="">Link a document manually…</option>
                      {documents.map((d) => <option key={d.id} value={d.id}>{d.vendor} · {money(d.amount, d.currency)} · {d.date}</option>)}
                    </select>
                    <button disabled={!pick} onClick={() => onOverride(txn.id, { status: 'MATCHED', documentId: pick })} className="rounded-lg bg-emerald-600 px-3 py-2 text-sm font-semibold text-white disabled:opacity-40">Link</button>
                  </div>
                )}
              </div>
            )}
          </section>
        </div>
      </aside>
    </div>
  );
}

function Part({ label, v = 0, max, hint }) {
  return (
    <div className="mb-2">
      <div className="flex justify-between text-xs"><span className="text-slate-700">{label}</span><span className="tabular text-slate-500">{v}/{max} · {hint}</span></div>
      <div className="mt-1 h-1.5 rounded-full bg-slate-200"><div className="h-1.5 rounded-full bg-indigo-500" style={{ width: `${(v / max) * 100}%` }} /></div>
    </div>
  );
}

// Real file preview when we have one; otherwise render the sample invoice as a paper-like card.
function Preview({ doc, file }) {
  if (file?.url) {
    return file.type?.startsWith('image/')
      ? <img src={file.url} alt="" className="w-full rounded-lg border border-slate-200" />
      : <iframe src={file.url} title="document" className="h-[60vh] w-full rounded-lg border border-slate-200 bg-white" />;
  }
  return (
    <div className="rounded-lg border border-slate-200 bg-white p-5 font-serif text-sm shadow-sm">
      <div className="flex justify-between">
        <div><div className="text-base font-bold">{doc.vendor}</div><div className="text-xs text-slate-500">Tax ID {doc.taxId || '—'}</div></div>
        <div className="text-right"><div className="text-xs font-bold uppercase tracking-widest text-slate-400">{doc.docType}</div><div className="text-xs">{doc.date}</div></div>
      </div>
      <table className="mt-6 w-full text-xs">
        <tbody>
          {(doc.lineItems || [{ description: 'Services', amount: doc.amount }]).map((li, i) => (
            <tr key={i} className="border-b border-slate-100"><td className="py-1.5">{li.description}</td><td className="py-1.5 text-right tabular">{money(li.amount, doc.currency)}</td></tr>
          ))}
        </tbody>
      </table>
      <div className="mt-3 flex justify-between border-t-2 border-slate-800 pt-2 font-bold"><span>Total ({doc.currency})</span><span className="tabular">{money(doc.amount, doc.currency)}</span></div>
      <div className="mt-6 text-center text-[10px] text-slate-400">Sample document · rendered preview</div>
    </div>
  );
}
