import { money } from '../lib/format.js';
import { BASE_CCY } from '@shared/sampleData.js';

export default function Kpis({ kpis }) {
  const tiles = [
    { label: 'Volume processed', value: money(kpis.volume, BASE_CCY), sub: `${kpis.counts.transactions} charges · ${kpis.counts.documents} documents` },
    { label: 'Auto-matched', value: `${kpis.autoMatchedPct}%`, sub: 'of bank charges, no human touch' },
    { label: 'Hidden FX fees found', value: money(kpis.fxFees, BASE_CCY), sub: 'paid above mid-market rate', accent: 'text-rose-600' },
    { label: 'Pending exceptions', value: kpis.exceptions, sub: 'review or missing documents', accent: kpis.exceptions ? 'text-amber-600' : '' },
  ];
  return (
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      {tiles.map((t) => (
        <div key={t.label} className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
          <div className="text-xs font-medium uppercase tracking-wide text-slate-500">{t.label}</div>
          <div className={`mt-1 text-2xl font-semibold tabular ${t.accent || 'text-slate-900'}`}>{t.value}</div>
          <div className="mt-1 text-xs text-slate-500">{t.sub}</div>
        </div>
      ))}
    </div>
  );
}
