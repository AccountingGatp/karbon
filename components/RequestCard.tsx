'use client';
// One document request: what is received, what is missing, reminders, and actions.
import { useState } from 'react';
import Link from 'next/link';
import { sb } from '@/lib/supabase/client';
import { Ic } from './icons';
import { localDate, prettyDate, daysBetween, TZ_LABEL } from '@/lib/requests';

export const STATUS: Record<string, [string, string]> = {
  scheduled: ['Scheduled', 'st-sched'], waiting: ['Waiting on client', 'st-wait'], replied: ['Client replied', 'st-rep'],
  no_response: ['No reply', 'st-none'], complete: ['Complete', 'st-done'], cancelled: ['Cancelled', 'st-off'], failed: ['Problem', 'st-fail']
};
const fmt = (iso?: string | null) => (iso ? new Date(iso).toLocaleString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' }) : '');

export async function requestAction(id: string, action: string, extra: any = {}) {
  const r = await fetch(`/api/requests/${id}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action, ...extra }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || 'Could not update the request.');
  return j;
}

export function reminderLine(req: any) {
  if (req.status === 'scheduled') return `Goes out ${fmt(req.send_at)} ${TZ_LABEL}`;
  if (['complete', 'cancelled'].includes(req.status)) return req.reminders_sent ? `${req.reminders_sent} reminder${req.reminders_sent > 1 ? 's' : ''} were sent` : 'No reminders were sent';
  if (req.status === 'replied') return `Client replied ${fmt(req.replied_at)}${req.reminders_sent ? ` · after ${req.reminders_sent} reminder${req.reminders_sent > 1 ? 's' : ''}` : ''}`;
  if (req.status === 'no_response') return `No reply after ${req.reminders_sent || 0} reminder${req.reminders_sent === 1 ? '' : 's'}`;
  if (req.status === 'failed') return req.last_error || 'Could not send';
  if (req.reminder_mode === 'off') return `Reminders off${req.reminders_sent ? ` · ${req.reminders_sent} sent` : ''}`;
  const n = `${req.reminders_sent || 0} of ${req.max_reminders} reminders sent`;
  if (!req.next_reminder_at) return n;
  return (req.reminders_sent || 0) >= req.max_reminders ? `${n} · marked "No reply" on ${fmt(req.next_reminder_at)} if nothing arrives` : `${n} · next ${fmt(req.next_reminder_at)}`;
}

export function dueLine(req: any) {
  if (!req.due_date) return '';
  if (!['waiting', 'no_response', 'scheduled'].includes(req.status)) return `Due ${prettyDate(req.due_date)}`;
  const late = daysBetween(req.due_date, localDate(new Date()));
  return late > 0 ? `Overdue by ${late} day${late > 1 ? 's' : ''}` : late === 0 ? 'Due today' : `Due ${prettyDate(req.due_date)}`;
}

export default function RequestCard({ req, items, onChanged, toast, people, showOpen = true }: {
  req: any; items: any[]; onChanged: () => void; toast: (t: string) => void; people: any[]; showOpen?: boolean;
}) {
  const [busy, setBusy] = useState('');
  const [local, setLocal] = useState<Record<string, boolean>>({});
  const list = [...items].sort((a, b) => a.position - b.position).map(i => ({ ...i, done: local[i.id] ?? i.done }));
  const got = list.filter(i => i.done).length;
  const [label, cls] = STATUS[req.status] || [req.status, ''];
  const open = ['waiting', 'replied', 'no_response'].includes(req.status);
  const late = req.due_date && ['waiting', 'no_response'].includes(req.status) && daysBetween(req.due_date, localDate(new Date())) > 0;
  const pname = (id: string) => people.find(p => p.id === id)?.full_name || 'someone';

  const act = async (action: string, ok: string, extra: any = {}) => {
    if (action === 'cancel' && !confirm(req.status === 'scheduled' ? 'Cancel this request? The email will not be sent.' : 'Cancel this request? No more reminders will be sent.')) return;
    setBusy(action);
    try { await requestAction(req.id, action, extra); toast(ok); onChanged(); }
    catch (e: any) { toast(e.message); }
    setBusy('');
  };

  const toggle = async (it: any) => {
    const done = !it.done;
    setLocal(l => ({ ...l, [it.id]: done }));
    const { error } = await sb().from('client_request_items').update({ done }).eq('id', it.id);
    if (error) { setLocal(l => { const n = { ...l }; delete n[it.id]; return n; }); return toast('Could not save: ' + error.message); }
    const allDone = list.every(x => (x.id === it.id ? done : x.done));
    try {
      if (allDone && open) { await requestAction(req.id, 'complete'); toast('Everything received: request complete, reminders stopped.'); }
      else if (!done && req.status === 'complete') { await requestAction(req.id, 'reopen'); toast('Request reopened.'); }
    } catch (e: any) { toast(e.message); }
    onChanged();
  };

  return (
    <div className={'rqc ' + cls}>
      <div className="rqc-top">
        <span className={'st ' + cls}>{label}</span>
        <span className="rqc-prog" title={`${got} of ${list.length} received`}><span style={{ width: `${list.length ? (got / list.length) * 100 : 0}%` }} /></span>
        <span className="sm mu">{got} of {list.length} received</span>
        {req.due_date && <span className={'sm' + (late ? ' late' : ' mu')}>{dueLine(req)}</span>}
      </div>
      <ul className="rqc-items">
        {list.map(it => (
          <li key={it.id}>
            <label className={it.done ? 'done' : ''}>
              <input type="checkbox" checked={!!it.done} disabled={['cancelled', 'scheduled'].includes(req.status)} onChange={() => toggle(it)} />
              <span>{it.title}</span>
              {it.done && it.done_by && <small className="mu">received · ticked by {pname(it.done_by)}</small>}
            </label>
          </li>
        ))}
      </ul>
      <p className={'rqc-rem sm' + (req.status === 'failed' ? ' err' : ' mu')}><Ic k="bell" />{reminderLine(req)}</p>
      <div className="rqc-act">
        {showOpen && req.thread_id && <Link className="btn" href={`/triage?f=${req.status === 'scheduled' ? 'scheduled' : 'inbox'}&id=${req.thread_id}`}>Open email</Link>}
        {open && <button onClick={() => act('remind_now', 'Reminder sent.')} disabled={!!busy}>{busy === 'remind_now' ? 'Sending…' : 'Send reminder now'}</button>}
        {open && req.reminder_mode !== 'off' && req.status === 'waiting' && <button onClick={() => act('stop', 'Reminders stopped.')} disabled={!!busy}>Stop reminders</button>}
        {open && (req.reminder_mode === 'off' || req.status !== 'waiting') && <button onClick={() => act('resume', 'Reminders back on.')} disabled={!!busy}>Resume reminders</button>}
        {open && <button onClick={() => act('complete', 'Marked complete.')} disabled={!!busy}>Mark complete</button>}
        {req.status === 'complete' && <button onClick={() => act('reopen', 'Request reopened.')} disabled={!!busy}>Reopen</button>}
        {req.status === 'failed' && <button className="pri" onClick={() => act('retry', req.sent_at ? 'Reminders will try again in a minute.' : 'Sent.', /stopped while sending/i.test(req.last_error || '') ? { confirm: confirm('Kaarbon may have sent this already. Check Sent in Gmail first. Send it again?') } : {})} disabled={!!busy}>{busy === 'retry' ? 'Trying…' : 'Try again'}</button>}
        {!['complete', 'cancelled'].includes(req.status) && <button className="danger" onClick={() => act('cancel', 'Request cancelled.')} disabled={!!busy}>Cancel request</button>}
      </div>
    </div>
  );
}

// Under the client's reply: "Which documents did they send?" with one-click ticking.
export function ReceivedBox({ req, items, who, attachments, onChanged, toast }: {
  req: any; items: any[]; who: string; attachments: any[]; onChanged: () => void; toast: (t: string) => void;
}) {
  const missing = [...items].sort((a, b) => a.position - b.position).filter(i => !i.done);
  const [pick, setPick] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);
  const [left, setLeft] = useState<string[] | null>(null);
  if (!missing.length && !left) return null;

  const save = async (ids: string[]) => {
    if (!ids.length) return toast('Tick the documents that arrived first.');
    setBusy(true);
    const { error } = await sb().from('client_request_items').update({ done: true }).in('id', ids);
    if (error) { setBusy(false); return toast('Could not save: ' + error.message); }
    const rest = missing.filter(i => !ids.includes(i.id)).map(i => i.title);
    try {
      if (!rest.length) { await requestAction(req.id, 'complete'); toast('Everything received: request complete, reminders stopped.'); }
      else toast(`${ids.length} marked received. Still missing: ${rest.join(', ')}.`);
    } catch (e: any) { toast(e.message); }
    setBusy(false); setPick({}); setLeft(rest.length ? rest : null);
    onChanged();
  };
  const keepReminding = async () => {
    setBusy(true);
    try { await requestAction(req.id, 'resume'); toast('Kaarbon will keep reminding them about the rest.'); setLeft(null); onChanged(); }
    catch (e: any) { toast(e.message); }
    setBusy(false);
  };

  if (left) return (
    <div className="rcvbox">
      <p><b>Still missing:</b> {left.join(', ')}</p>
      <div className="rqc-act">
        {req.status !== 'waiting' || req.reminder_mode === 'off'
          ? <button className="pri" onClick={keepReminding} disabled={busy}>Keep reminding them about these</button>
          : <span className="mu sm">Reminders continue for these.</span>}
        <button onClick={() => setLeft(null)}>OK</button>
      </div>
    </div>
  );

  const chosen = missing.filter(i => pick[i.id]).map(i => i.id);
  return (
    <div className="rcvbox">
      <p><Ic k="clip" /><b>{who} replied{attachments.length ? ` with ${attachments.length} attachment${attachments.length > 1 ? 's' : ''}` : ''}.</b> Which documents did they send?</p>
      <ul>
        {missing.map(i => (
          <li key={i.id}><label><input type="checkbox" checked={!!pick[i.id]} onChange={e => setPick(p => ({ ...p, [i.id]: e.target.checked }))} />{i.title}</label></li>
        ))}
      </ul>
      <div className="rqc-act">
        <button className="pri" onClick={() => save(chosen)} disabled={busy || !chosen.length}>{chosen.length ? `Mark ${chosen.length} as received` : 'Tick what arrived'}</button>
        <button onClick={() => save(missing.map(i => i.id))} disabled={busy}>Everything received</button>
      </div>
    </div>
  );
}
