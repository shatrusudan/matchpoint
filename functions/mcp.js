// MatchPoint as a remote MCP server (Streamable HTTP, stateless). Lets Claude, Gemini CLI or any MCP
// client query exceptions, explain matches, approve/reject and pull FX fee reports.
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import { loadState, setOverride } from './state.js';
import { exceptions, explain, feeReport, summaryText, reportRows } from './shared/insights.js';

const text = (t) => ({ content: [{ type: 'text', text: typeof t === 'string' ? t : JSON.stringify(t, null, 2) }] });

export function buildServer() {
  const server = new McpServer({ name: 'matchpoint', version: '1.0.0' });

  server.registerTool('get_summary', {
    title: 'Reconciliation summary',
    description: 'KPIs: volume, auto-match rate, open exceptions and hidden FX fees.',
    inputSchema: {},
    annotations: { readOnlyHint: true },
  }, async () => {
    const s = await loadState();
    return text(`${summaryText(s.kpis, s.baseCcy)}\n\n${JSON.stringify(s.kpis, null, 2)}`);
  });

  server.registerTool('list_exceptions', {
    title: 'List exceptions',
    description: 'Items needing attention. status=UNMATCHED (missing invoice, no payment, duplicate) or REVIEW (probable match awaiting a decision). Omit for both.',
    inputSchema: { status: z.enum(['UNMATCHED', 'REVIEW']).optional() },
    annotations: { readOnlyHint: true },
  }, async ({ status }) => {
    const s = await loadState();
    return text(exceptions(s.view, status).map((r) => ({
      ref: r.ref, status: r.status, score: r.score, flags: r.flags, date: r.date,
      vendor: r.doc?.vendor ?? null, invoice: r.doc ? `${r.doc.amount} ${r.doc.currency}` : null,
      bank: r.txn ? `${r.txn.description} ${r.txn.amount} ${r.txn.currency}` : null,
    })));
  });

  server.registerTool('explain_match', {
    title: 'Explain a match',
    description: 'Score breakdown (amount/vendor/date), FX rate and implied fee for one item. ref = transaction id (e.g. txn-03) or document id.',
    inputSchema: { ref: z.string() },
    annotations: { readOnlyHint: true },
  }, async ({ ref }) => text(explain((await loadState()).view, ref)));

  server.registerTool('fx_fee_report', {
    title: 'FX fee report',
    description: 'Biggest FX markups paid above the mid-market rate, highest first.',
    inputSchema: { limit: z.number().int().min(1).max(50).optional() },
    annotations: { readOnlyHint: true },
  }, async ({ limit }) => text(feeReport((await loadState()).view, limit ?? 10)));

  server.registerTool('export_report', {
    title: 'Export reconciliation rows',
    description: 'All reconciliation rows (one per match or exception) as JSON, for spreadsheets.',
    inputSchema: {},
    annotations: { readOnlyHint: true },
  }, async () => text(reportRows((await loadState()).view)));

  server.registerTool('approve_match', {
    title: 'Approve a match',
    description: 'Confirm that a bank charge matches a document. Omit document_id to approve the currently proposed document.',
    inputSchema: { transaction_id: z.string(), document_id: z.string().optional() },
    annotations: { destructiveHint: false, idempotentHint: true },
  }, async ({ transaction_id, document_id }) => {
    const s = await loadState();
    const r = s.view.find((x) => x.transactionId === transaction_id);
    const docId = document_id || r?.documentId;
    if (!r) return text(`No bank charge ${transaction_id}.`);
    if (!docId || !s.documents.some((d) => d.id === docId)) return text(`No document to approve for ${transaction_id}; pass document_id.`);
    await setOverride(transaction_id, { status: 'MATCHED', documentId: docId }, 'mcp');
    return text(`Approved ${transaction_id} ↔ ${docId}. The dashboard updates in a few seconds.`);
  });

  server.registerTool('reject_match', {
    title: 'Reject a match',
    description: 'Mark a bank charge as not matching its proposed document.',
    inputSchema: { transaction_id: z.string() },
    annotations: { destructiveHint: false, idempotentHint: true },
  }, async ({ transaction_id }) => {
    await setOverride(transaction_id, { status: 'REJECTED' }, 'mcp');
    return text(`Rejected ${transaction_id}.`);
  });

  server.registerTool('undo_decision', {
    title: 'Undo a manual decision',
    description: 'Remove an approve/reject so the algorithm decides again.',
    inputSchema: { transaction_id: z.string() },
    annotations: { idempotentHint: true },
  }, async ({ transaction_id }) => {
    await setOverride(transaction_id, null);
    return text(`Cleared the decision on ${transaction_id}.`);
  });

  return server;
}

// Cloud Functions onRequest handler (Express req/res).
export async function handleMcp(req, res) {
  if (req.method !== 'POST') return res.status(405).json({ jsonrpc: '2.0', error: { code: -32000, message: 'Use POST (stateless server)' }, id: null });
  const server = buildServer();
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on('close', () => { transport.close(); server.close(); });
  await server.connect(transport);
  await transport.handleRequest(req, res, req.body);
}
