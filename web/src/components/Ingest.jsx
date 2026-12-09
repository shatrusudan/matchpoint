import { useRef, useState } from 'react';
import { parseStatement } from '../lib/csv.js';
import { extractDocument, extractionAvailable } from '../lib/extract.js';
import ManualEntry from './ManualEntry.jsx';

export default function Ingest({ mode, actions, onToast }) {
  const input = useRef(null);
  const [drag, setDrag] = useState(false);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState(null); // file awaiting manual entry

  async function handle(files) {
    for (const file of files) {
      const name = file.name.toLowerCase();
      try {
        setBusy(true);
        if (name.endsWith('.csv') || file.type === 'text/csv') {
          const txns = parseStatement(await file.text());
          await actions.addTransactions(txns);
          onToast(`Imported ${txns.length} bank lines from ${file.name}`);
        } else if (mode === 'live') {
          await actions.uploadFile(file);
          onToast(`Uploaded ${file.name}. Gemini is extracting it…`);
        } else if (extractionAvailable) {
          const fields = await extractDocument(file);
          await actions.addDocument({ ...fields, id: `up-${Date.now()}`, source: 'upload', fileName: file.name }, file);
          onToast(`Gemini extracted ${fields.vendor} · ${fields.amount} ${fields.currency}`);
        } else {
          setPending(file); // no Gemini endpoint: let the user type the fields
        }
      } catch (e) {
        onToast(e.message, 'error');
      } finally {
        setBusy(false);
      }
    }
  }

  return (
    <div className="flex flex-col gap-3 lg:flex-row">
      <div
        onDragOver={(e) => { e.preventDefault(); setDrag(true); }}
        onDragLeave={() => setDrag(false)}
        onDrop={(e) => { e.preventDefault(); setDrag(false); handle([...e.dataTransfer.files]); }}
        onClick={() => input.current?.click()}
        className={`flex flex-1 cursor-pointer items-center justify-center rounded-xl border-2 border-dashed p-5 text-sm transition ${drag ? 'border-indigo-500 bg-indigo-50' : 'border-slate-300 bg-white hover:border-indigo-400'}`}
      >
        <input ref={input} type="file" multiple accept=".csv,.pdf,image/*" className="hidden" onChange={(e) => { handle([...e.target.files]); e.target.value = ''; }} />
        <div className="text-center">
          <div className="font-medium text-slate-800">{busy ? 'Processing…' : 'Drop invoices, receipts (PDF/photo) or a bank statement CSV'}</div>
          <div className="mt-1 text-xs text-slate-500">
            {mode === 'live' || extractionAvailable ? 'PDFs and photos are read by Gemini 3.8 Flash' : 'Demo mode: Gemini not connected, PDFs open a quick manual-entry form'}
          </div>
        </div>
      </div>
      <div className="flex gap-2 lg:flex-col">
        <button onClick={() => actions.loadSample()} className="flex-1 rounded-xl bg-indigo-600 px-4 py-3 text-sm font-semibold text-white shadow-sm hover:bg-indigo-500">
          Load sample cross-border data
        </button>
        <button onClick={() => actions.reset()} className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-sm text-slate-700 hover:bg-slate-50">Reset</button>
      </div>
      {pending && (
        <ManualEntry
          file={pending}
          onCancel={() => setPending(null)}
          onSave={(doc) => { actions.addDocument(doc, pending); setPending(null); onToast(`Added ${doc.vendor}`); }}
        />
      )}
    </div>
  );
}
