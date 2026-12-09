export const money = (n, ccy) =>
  n == null || !ccy ? '—' : new Intl.NumberFormat('en-US', { style: 'currency', currency: ccy, maximumFractionDigits: 2 }).format(n);
export const pct = (x, digits = 1) => (x == null ? '—' : `${x > 0 ? '+' : ''}${(x * 100).toFixed(digits)}%`);
export const STATUS_STYLE = {
  MATCHED: 'bg-emerald-100 text-emerald-800 ring-emerald-200',
  REVIEW: 'bg-amber-100 text-amber-800 ring-amber-200',
  UNMATCHED: 'bg-rose-100 text-rose-800 ring-rose-200',
  REJECTED: 'bg-slate-200 text-slate-700 ring-slate-300',
};
export const FLAG_LABEL = {
  HIGH_FX_FEE: 'High FX fee',
  MISSING_DOCUMENT: 'Missing invoice',
  NO_PAYMENT_FOUND: 'No payment yet',
  POSSIBLE_DUPLICATE_CHARGE: 'Possible duplicate',
};
