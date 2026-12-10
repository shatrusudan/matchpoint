import { useState, useRef, useEffect } from 'react';
import { handleCommand } from '@shared/insights.js';
import { BASE_CCY } from '@shared/sampleData.js';

// Try the WhatsApp bot's commands from the dashboard. Uses the same handleCommand as the real webhook.
export default function ChatSim({ view, kpis, onAction }) {
  const [msgs, setMsgs] = useState([{ me: false, text: 'Hi! Try "report", "missing", "review", "fees", "why txn-03" or "approve txn-03".' }]);
  const [text, setText] = useState('');
  const end = useRef(null);
  useEffect(() => { end.current?.scrollIntoView({ block: 'nearest' }); }, [msgs]);

  const send = (t) => {
    if (!t.trim()) return;
    const { reply, action } = handleCommand(t, { view, kpis, baseCcy: BASE_CCY });
    if (action) onAction(action.transactionId, action.override);
    setMsgs((m) => [...m, { me: true, text: t }, { me: false, text: reply }]);
    setText('');
  };

  return (
    <div className="flex h-full flex-col">
      <div className="flex-1 space-y-2 overflow-auto bg-[#efeae2] p-3" style={{ maxHeight: 470 }}>
        {msgs.map((m, i) => (
          <div key={i} className={`max-w-[88%] whitespace-pre-wrap rounded-lg px-2.5 py-1.5 text-xs shadow-sm ${m.me ? 'ml-auto bg-[#d9fdd3]' : 'bg-white'}`}>{m.text}</div>
        ))}
        <div ref={end} />
      </div>
      <div className="flex flex-wrap gap-1 border-t border-slate-200 px-2 pt-2">
        {['report', 'missing', 'review', 'fees'].map((q) => (
          <button key={q} onClick={() => send(q)} className="rounded-full border border-slate-300 px-2 py-0.5 text-[11px] text-slate-600 hover:bg-slate-50">{q}</button>
        ))}
      </div>
      <form className="flex gap-2 p-2" onSubmit={(e) => { e.preventDefault(); send(text); }}>
        <input value={text} onChange={(e) => setText(e.target.value)} placeholder="Message MatchPoint…" className="flex-1 rounded-full border border-slate-300 px-3 py-1.5 text-xs" />
        <button className="rounded-full bg-[#25d366] px-3 text-xs font-semibold text-white">Send</button>
      </form>
    </div>
  );
}
