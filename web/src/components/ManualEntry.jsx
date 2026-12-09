import { useMemo, useState } from 'react';

// Fallback when Gemini isn't connected: show the file and let the user type the fields Gemini would extract.
export default function ManualEntry({ file, onSave, onCancel }) {
  const url = useMemo(() => URL.createObjectURL(file), [file]);
  const [f, setF] = useState({ docType: 'INVOICE', vendor: '', date: new Date().toISOString().slice(0, 10), amount: '', currency: 'USD', taxId: '' });
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const ok = f.vendor && f.date && Number(f.amount) > 0 && /^[A-Z]{3}$/.test(f.currency);
  const field = 'mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
      <div className="grid max-h-[90vh] w-full max-w-4xl grid-cols-1 overflow-hidden rounded-2xl bg-white shadow-xl md:grid-cols-2">
        <div className="h-72 bg-slate-100 md:h-auto">
          {file.type.startsWith('image/') ? <img src={url} className="h-full w-full object-contain" alt="" /> : <iframe src={url} className="h-full w-full" title="preview" />}
        </div>
        <form className="space-y-3 overflow-auto p-5" onSubmit={(e) => { e.preventDefault(); onSave({ ...f, amount: Number(f.amount), currency: f.currency.toUpperCase(), id: `up-${Date.now()}`, source: 'manual', fileName: file.name }); }}>
          <h3 className="text-lg font-semibold">Enter document fields</h3>
          <p className="text-xs text-slate-500">Gemini isn't connected in demo mode. In live mode these fields are extracted automatically.</p>
          <label className="block text-sm">Type
            <select className={field} value={f.docType} onChange={set('docType')}><option>INVOICE</option><option>RECEIPT</option></select>
          </label>
          <label className="block text-sm">Vendor<input className={field} value={f.vendor} onChange={set('vendor')} autoFocus /></label>
          <div className="grid grid-cols-3 gap-2">
            <label className="col-span-1 block text-sm">Date<input type="date" className={field} value={f.date} onChange={set('date')} /></label>
            <label className="block text-sm">Amount<input inputMode="decimal" className={field} value={f.amount} onChange={set('amount')} /></label>
            <label className="block text-sm">Currency<input className={field} value={f.currency} onChange={(e) => setF({ ...f, currency: e.target.value.toUpperCase() })} maxLength={3} /></label>
          </div>
          <label className="block text-sm">Tax ID<input className={field} value={f.taxId} onChange={set('taxId')} /></label>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={onCancel} className="rounded-lg px-4 py-2 text-sm text-slate-600 hover:bg-slate-100">Cancel</button>
            <button disabled={!ok} className="rounded-lg bg-indigo-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-40">Add document</button>
          </div>
        </form>
      </div>
    </div>
  );
}
