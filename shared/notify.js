// Alert rules + message templates, shared by the dashboard's simulated alert feed and Cloud Functions.

export const money = (n, ccy) =>
  n == null ? '—' : new Intl.NumberFormat('en-US', { style: 'currency', currency: ccy, maximumFractionDigits: 2 }).format(n);

// Returns alerts for one result whose status/flags changed. `prev` is the previous result (or undefined).
export function alertsFor(result, prev, { docById, txnById, dashboardUrl = '' }) {
  const changed = !prev || prev.status !== result.status || prev.flags.join() !== result.flags.join();
  if (!changed || result.manual) return [];
  const t = result.transactionId ? txnById[result.transactionId] : null;
  const d = result.documentId ? docById[result.documentId] : null;
  const link = `${dashboardUrl}#/item/${encodeURIComponent(result.id)}`;
  const out = [];
  const push = (severity, title, text) => out.push({ id: `${result.id}:${title}`, resultId: result.id, severity, title, text, link });

  if (result.flags.includes('POSSIBLE_DUPLICATE_CHARGE') && t) {
    push('high', 'Possible duplicate charge',
      `🔁 Possible duplicate: ${money(t.amount, t.currency)} at '${t.description}' on ${t.date} looks like a repeat of an already-matched charge. Review: ${link}`);
  } else if (result.status === 'UNMATCHED' && t) {
    push('high', 'Missing invoice',
      `⚠️ Action needed: bank charge of ${money(t.amount, t.currency)} at '${t.description}' (${t.date}) has no matching invoice. Reply with a photo/PDF or review here: ${link}`);
  }
  if (result.status === 'REVIEW' && t && d) {
    push('medium', 'Needs review',
      `🟡 Review: '${t.description}' ${money(t.amount, t.currency)} probably matches ${d.vendor} ${money(d.amount, d.currency)} (score ${result.score}%). Confirm: ${link}`);
  }
  if (result.flags.includes('HIGH_FX_FEE') && t && d) {
    push('medium', 'High FX fee',
      `💸 High FX fee: ${d.vendor} invoice ${money(d.amount, d.currency)} settled at ${money(t.amount, t.currency)}, a ${(result.impliedFee * 100).toFixed(1)}% markup (${money(result.feeAmount, t.currency)}) over the mid-market rate. ${link}`);
  }
  return out;
}

export function emailHtml(alerts, dashboardUrl = '') {
  const rows = alerts.map((a) => `<tr><td style="padding:8px;border-bottom:1px solid #eee"><b>${esc(a.title)}</b><br>${esc(a.text)}<br><a href="${esc(a.link)}">Open in dashboard</a></td></tr>`).join('');
  return `<div style="font-family:system-ui,sans-serif;max-width:560px"><h2>Reconciliation alerts (${alerts.length})</h2><table style="width:100%;border-collapse:collapse">${rows}</table><p><a href="${esc(dashboardUrl)}">Open dashboard</a></p></div>`;
}

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

export function summaryHtml(k, { baseCcy, accountLabel = '', dashboardUrl = '', topFees = [] }) {
  const tile = (label, value) => `<td style="padding:12px;border:1px solid #eee"><div style="font-size:11px;color:#666;text-transform:uppercase">${esc(label)}</div><div style="font-size:22px;font-weight:600">${esc(value)}</div></td>`;
  const fees = topFees.map((f) => `<li>${esc(f.vendor)}: ${esc(money(f.fee, f.ccy))} (${(f.pct * 100).toFixed(1)}%)</li>`).join('');
  return `<div style="font-family:system-ui,sans-serif;max-width:560px">
<h2>MatchPoint weekly summary ${esc(accountLabel)}</h2>
<table style="border-collapse:collapse;width:100%"><tr>${tile('Volume', money(k.volume, baseCcy))}${tile('Auto-matched', `${k.autoMatchedPct}%`)}</tr>
<tr>${tile('Hidden FX fees', money(k.fxFees, baseCcy))}${tile('Open exceptions', k.exceptions)}</tr></table>
${fees ? `<h3>Biggest FX markups</h3><ul>${fees}</ul>` : ''}
<p><a href="${esc(dashboardUrl)}">Open the dashboard</a></p></div>`;
}
