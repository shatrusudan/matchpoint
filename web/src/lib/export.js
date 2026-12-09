import Papa from 'papaparse';

// Reconciliation report for the accountant: one row per match/exception.
export function downloadReport(rows) {
  const data = rows.map((r) => ({
    date: r.date,
    status: r.status,
    score: r.score,
    vendor: r.doc?.vendor ?? '',
    doc_type: r.doc?.docType ?? '',
    tax_id: r.doc?.taxId ?? '',
    invoice_amount: r.doc?.amount ?? '',
    invoice_currency: r.doc?.currency ?? '',
    bank_descriptor: r.txn?.description ?? '',
    settled_amount: r.txn?.amount ?? '',
    settled_currency: r.txn?.currency ?? '',
    mid_market_rate: r.rate != null ? Number(r.rate.toFixed(6)) : '',
    expected_at_mid_market: r.expectedAmount ?? '',
    fx_fee_amount: r.feeAmount ?? '',
    fx_fee_pct: r.impliedFee != null ? (r.impliedFee * 100).toFixed(2) : '',
    flags: (r.flags || []).join(' '),
    manual_decision: r.manual ? 'yes' : '',
  }));
  const blob = new Blob([Papa.unparse(data)], { type: 'text/csv;charset=utf-8' });
  const a = Object.assign(document.createElement('a'), {
    href: URL.createObjectURL(blob),
    download: `matchpoint-reconciliation-${new Date().toISOString().slice(0, 10)}.csv`,
  });
  a.click();
  URL.revokeObjectURL(a.href);
}
