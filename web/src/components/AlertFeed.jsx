// Shows WhatsApp/email alerts. In demo mode they are simulated; in live mode they come from the `alerts` collection
// that Cloud Functions write after sending via Twilio/Resend.
export default function AlertFeed({ alerts, mode, onOpen }) {
  return (
    <div className="flex h-full flex-col rounded-xl border border-slate-200 bg-white shadow-sm">
      <div className="flex items-center justify-between border-b border-slate-200 px-4 py-3">
        <h3 className="text-sm font-semibold">Alerts</h3>
        <span className="text-[10px] uppercase tracking-wide text-slate-400">{mode === 'demo' ? 'simulated' : 'sent via Twilio / Resend'}</span>
      </div>
      <div className="flex-1 space-y-2 overflow-auto bg-[#efeae2] p-3" style={{ maxHeight: 520 }}>
        {alerts.length === 0 && <div className="py-10 text-center text-xs text-slate-500">Exceptions will appear here as WhatsApp and email alerts.</div>}
        {alerts.map((a) => (
          <button key={a.id + a.at} onClick={() => onOpen(a.resultId)} className={`block w-full rounded-lg p-2.5 text-left text-xs shadow-sm ${a.channel === 'whatsapp' ? 'bg-[#d9fdd3]' : 'bg-white'}`}>
            <div className="mb-1 flex justify-between gap-2 text-[10px] font-semibold uppercase tracking-wide text-slate-500">
              <span>{a.channel === 'whatsapp' ? 'WhatsApp' : 'Email'} · {a.title}</span>
              <span>{new Date(a.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
            </div>
            <div className="whitespace-pre-wrap text-slate-800">{a.text.replace(/https?:\/\/\S+/g, '🔗 open')}</div>
          </button>
        ))}
      </div>
    </div>
  );
}
