// Read-side queries over reconciliation results, shared by WhatsApp commands, the MCP server,
// the Sheets export and the dashboard's WhatsApp simulator. Pure functions, no I/O.
import { money } from './notify.js';
import { CONFIG } from './matcher.js';

const FLAG_TEXT = {
  HIGH_FX_FEE: 'high FX fee',
  MISSING_DOCUMENT: 'missing invoice',
  NO_PAYMENT_FOUND: 'no payment yet',
  POSSIBLE_DUPLICATE_CHARGE: 'possible duplicate',
};

export function buildView({ documents, transactions, results }) {
  const docById = Object.fromEntries(documents.map((d) => [d.id, d]));
  const txnById = Object.fromEntries(transactions.map((t) => [t.id, t]));
  return results.map((r) => {
    const doc = r.documentId ? docById[r.documentId] : null;
    const txn = r.transactionId ? txnById[r.transactionId] : null;
    return { ...r, doc, txn, date: txn?.date || doc?.date, ref: r.transactionId || r.documentId };
  });
}

const label = (r) => r.doc?.vendor || r.txn?.description || r.ref;
const amounts = (r) => [r.doc && money(r.doc.amount, r.doc.currency), r.txn && money(r.txn.amount, r.txn.currency)].filter(Boolean).join(' → ');

export function exceptions(view, status) {
  const wanted = status ? [status] : ['REVIEW', 'UNMATCHED'];
  return view
    .filter((r) => wanted.includes(r.status))
    .sort((a, b) => (a.status === b.status ? (b.date || '').localeCompare(a.date || '') : a.status === 'UNMATCHED' ? -1 : 1));
}

export function feeReport(view, limit = 5) {
  const rows = view.filter((r) => r.feeAmount > 0 && r.txn && r.doc && r.status !== 'REJECTED')
    .sort((a, b) => b.impliedFee - a.impliedFee);
  return rows.slice(0, limit).map((r) => ({
    ref: r.ref, vendor: r.doc.vendor, invoice: money(r.doc.amount, r.doc.currency), settled: money(r.txn.amount, r.txn.currency),
    feePct: Math.round(r.impliedFee * 1000) / 10, fee: money(r.feeAmount, r.txn.currency), feeAmount: r.feeAmount, currency: r.txn.currency,
    flagged: r.flags.includes('HIGH_FX_FEE'),
  }));
}

export function explain(view, ref) {
  const r = view.find((x) => x.ref === ref || x.transactionId === ref || x.documentId === ref || x.id === ref);
  if (!r) return `No item "${ref}". Send "missing" or "review" to see refs.`;
  const lines = [`${label(r)}: ${r.status}${r.manual ? ' (manual decision)' : ''}`];
  if (r.txn) lines.push(`Bank: ${r.txn.description}, ${money(r.txn.amount, r.txn.currency)} on ${r.txn.date}`);
  if (r.doc) lines.push(`${r.doc.docType === 'RECEIPT' ? 'Receipt' : 'Invoice'}: ${r.doc.vendor}, ${money(r.doc.amount, r.doc.currency)} on ${r.doc.date}`);
  if (r.score > 0 && r.parts) {
    lines.push(`Score ${r.score}/100 = amount ${r.parts.amount}/${CONFIG.weights.amount} + vendor ${r.parts.vendor}/${CONFIG.weights.vendor} + date ${r.parts.date}/${CONFIG.weights.date}`);
    if (r.rate && r.rate !== 1) lines.push(`Mid-market ${r.rate.toFixed(4)} → expected ${money(r.expectedAmount, r.txn.currency)}; paid ${(r.impliedFee * 100).toFixed(1)}% more (${money(r.feeAmount, r.txn.currency)})`);
    lines.push(`Vendor names ${Math.round((r.vendorSimilarity || 0) * 100)}% similar${r.vendorHint ? ' (confirmed by Gemini / past approval)' : ''}; ${r.daysApart} day(s) apart`);
  }
  if (r.flags?.length) lines.push(`Flags: ${r.flags.map((f) => FLAG_TEXT[f] || f).join(', ')}`);
  return lines.join('\n');
}

export function summaryText(kpis, baseCcy) {
  return `📊 MatchPoint: ${kpis.counts.transactions} charges, ${money(kpis.volume, baseCcy)} volume. ` +
    `${kpis.autoMatchedPct}% auto-matched, ${kpis.exceptions} open exceptions, ${money(kpis.fxFees, baseCcy)} hidden FX fees.`;
}

const HELP = `MatchPoint commands:
• report: short summary
• missing: charges without an invoice
• review: matches waiting for a decision
• fees: biggest FX markups
• why <ref>: explain a match (e.g. why txn-03)
• approve <ref> / reject <ref>
• or just send a photo/PDF of an invoice`;

// Parses a WhatsApp/chat command. Returns { reply, action? }; the caller performs actions
// (approve/reject) and may append a confirmation.
export function handleCommand(text, { view, kpis, baseCcy }) {
  const t = String(text || '').trim().toLowerCase();
  const arg = t.split(/\s+/).slice(1).join(' ');
  const list = (rows, empty) => rows.length
    ? rows.slice(0, 8).map((r) => `• ${r.ref}: ${label(r)} ${amounts(r)}${r.flags?.length ? ` (${r.flags.map((f) => FLAG_TEXT[f] || f).join(', ')})` : ''}`).join('\n') + (rows.length > 8 ? `\n…and ${rows.length - 8} more` : '')
    : empty;

  if (/^(hi|hello|help|menu|\?)/.test(t) || !t) return { reply: HELP };
  if (/^(report|summary|status|stats)/.test(t)) return { reply: summaryText(kpis, baseCcy) + '\nSend "missing", "review" or "fees" for details.' };
  if (/missing|unmatched|what'?s missing/.test(t)) {
    return { reply: `❗ Unmatched:\n${list(exceptions(view, 'UNMATCHED'), 'Nothing missing. 🎉')}\nReply with a photo/PDF of the invoice to fix one.` };
  }
  if (/^review|pending/.test(t)) {
    return { reply: `🟡 Needs review:\n${list(exceptions(view, 'REVIEW'), 'Nothing to review.')}\nSend "approve <ref>" or "reject <ref>".` };
  }
  if (/^fee|fx/.test(t)) {
    const rows = feeReport(view, 5);
    return { reply: rows.length ? `💸 Biggest FX markups:\n${rows.map((f) => `• ${f.vendor}: ${f.feePct}% (${f.fee})${f.flagged ? ' ⚠️' : ''}`).join('\n')}` : 'No FX fees detected yet.' };
  }
  if (/^(why|explain)\b/.test(t)) return { reply: arg ? explain(view, arg) : 'Usage: why <ref>, e.g. why txn-03' };
  const m = t.match(/^(approve|reject)\s+(\S+)/);
  if (m) {
    const r = view.find((x) => x.ref === m[2] || x.transactionId === m[2]);
    if (!r?.transactionId) return { reply: `No bank charge "${m[2]}". Send "review" to see refs.` };
    if (m[1] === 'approve' && !r.documentId) return { reply: `${r.ref} has no matching document to approve. Send its invoice as a photo/PDF instead.` };
    return {
      reply: m[1] === 'approve' ? `✅ Approved ${r.ref}: ${label(r).replace(/\.$/, "")}.` : `❌ Rejected ${r.ref}. It will show as unmatched.`,
      action: m[1] === 'approve' ? { transactionId: r.transactionId, override: { status: 'MATCHED', documentId: r.documentId } } : { transactionId: r.transactionId, override: { status: 'REJECTED' } },
    };
  }
  return { reply: `Sorry, I didn't get that.\n\n${HELP}` };
}

// Flat rows for Sheets / CSV.
export function reportRows(view) {
  return view.map((r) => ({
    ref: r.ref, date: r.date, status: r.status, score: r.score, vendor: r.doc?.vendor ?? '', invoice_amount: r.doc?.amount ?? '',
    invoice_currency: r.doc?.currency ?? '', bank_descriptor: r.txn?.description ?? '', settled_amount: r.txn?.amount ?? '',
    settled_currency: r.txn?.currency ?? '', fx_rate: r.rate ?? '', fx_fee_pct: r.impliedFee != null ? Math.round(r.impliedFee * 10000) / 100 : '',
    fx_fee_amount: r.feeAmount ?? '', flags: (r.flags || []).join(' '), manual: r.manual ? 'yes' : '',
  }));
}
