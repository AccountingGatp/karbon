'use client';
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { sb } from '@/lib/supabase/client';
import { LABELS } from '@/lib/templates';
import { useApp } from './Shell';
import { Av, Ic, LabelChip, fut, rel, today } from './icons';
import CreateWork from './CreateWork';
import EmailBody from './EmailBody';
import { fileSize, realFiles } from '@/lib/attachments';
import { decodeEntities } from '@/lib/text';
import { cached, loadThread } from '@/lib/thread-cache';
import { domainOf, PUBLIC_DOMAINS } from '@/lib/domains';
import { replyTargets } from '@/lib/forward';
import RequestCard, { ReceivedBox, STATUS } from './RequestCard';
import { sendLaterPresets, checkSendAt, TZ_LABEL } from '@/lib/requests';

const fmtAt = (d: Date | string) => new Date(d).toLocaleString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' });
const toLocalInput = (d: Date) => new Date(d.getTime() + 330 * 60000).toISOString().slice(0, 16);
const fromLocalInput = (v: string) => new Date(v + ':00+05:30');
async function outbox(id: string, action: string, extra: any = {}) {
  const r = await fetch(`/api/outbox/${id}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action, ...extra }) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || 'Could not do that.');
  return j;
}

const at9 = (days: number) => { const x = new Date(); x.setDate(x.getDate() + days); x.setHours(9, 0, 0, 0); return x; };
const SNOOZE: Record<string, () => Date> = {
  '3h': () => new Date(Date.now() + 3 * 36e5),
  tm: () => at9(1),
  nw: () => { const x = new Date(); return at9(((8 - x.getDay()) % 7) || 7); }
};

// The folder a move sends conversations to (snoozes go to Later).
export const destFolder = (dest: string) => (SNOOZE[dest] ? 'later' : dest);
export const snoozeUntil = (dest: string) => (SNOOZE[dest] ? SNOOZE[dest]().toISOString() : null);

export async function moveThreads(ids: string[], dest: string) {
  const lb = ids.length > 1 ? `${ids.length} conversations` : 'Conversation';
  if (SNOOZE[dest]) {
    const until = SNOOZE[dest]();
    const { error } = await sb().from('threads').update({ folder: 'later', snooze_until: until.toISOString() }).in('id', ids);
    if (error) throw error;
    return `${lb} snoozed until ${fut(until.getTime())}`;
  }
  const { error } = await sb().from('threads').update({ folder: dest, snooze_until: null }).in('id', ids);
  if (error) throw error;
  return dest === 'cleared' ? `${lb} cleared` : dest === 'low' ? `${lb} moved to Low priority` : `${lb} moved to Triage`;
}

// Client list for the timeline picker, shared by every opened email.
let clientsCache: { at: number; p: Promise<any[]> } | null = null;
export const forgetClients = () => { clientsCache = null; };
function loadClients() {
  if (!clientsCache || Date.now() - clientsCache.at > 5 * 60_000) {
    clientsCache = { at: Date.now(), p: sb().from('clients').select('*').order('name').limit(5000).then(({ data }: any) => data || []) };
  }
  return clientsCache.p;
}

type PaneProps = {
  t: any; onBack: () => void;
  onPatch: (id: string, patch: any) => void;           // instant local update
  onMove: (ids: string[], dest: string) => void;       // optimistic move with next selection
  onRefresh: (id: string) => void;                     // re-read this conversation's row
};

export default function ThreadPane({ t, onBack, onPatch, onMove, onRefresh }: PaneProps) {
  const { me, people, toast, refreshCounts, mailboxes } = useApp();
  const first = cached(t.id);
  const [msgs, setMsgs] = useState<any[]>(first?.msgs || []);
  const [notes, setNotes] = useState<any[]>(first?.notes || []);
  const [loaded, setLoaded] = useState(!!first);
  const [clients, setClients] = useState<any[]>([]);
  const [work, setWork] = useState<any[]>([]);
  const [exp, setExp] = useState<Record<string, boolean>>({});
  const [plain, setPlain] = useState<Record<string, boolean>>({});
  const [cmp, setCmp] = useState<null | 'reply' | 'all' | 'fwd' | 'note'>(null);
  const [to, setTo] = useState('');
  const [cc, setCc] = useState('');
  const [showCc, setShowCc] = useState(false);
  const [from, setFrom] = useState<string>(t.mailbox_id);
  const [ccShared, setCcShared] = useState(true);
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);
  const [mk, setMk] = useState(false);
  const [side, setSide] = useState(false);
  const [pending, setPending] = useState<string | null>(null);
  const [ruleBusy, setRuleBusy] = useState(false);
  const [knownSenders, setKnownSenders] = useState<Set<string>>(new Set());

  // Shows cached content at once, then refreshes quietly in the background.
  const load = useCallback(async () => {
    try {
      const e = await loadThread(t.id);
      setMsgs(e.msgs); setNotes(e.notes); setLoaded(true);
    } catch (err: any) {
      setLoaded(true);
      toast('Could not load this email: ' + (err?.message || 'network error'));
    }
  }, [t.id, toast]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => { let alive = true; loadClients().then(c => { if (alive) setClients(c); }); return () => { alive = false; }; }, []);
  useEffect(() => {
    if (!t.client_id) { setWork([]); return; }
    sb().from('work_items').select('id,title,status,due_date').eq('client_id', t.client_id).neq('status', 'done').order('due_date').then(({ data }: any) => setWork(data || []));
  }, [t.client_id]);
  // Document requests on this conversation.
  const [reqs, setReqs] = useState<any[]>([]);
  const [reqItems, setReqItems] = useState<Record<string, any[]>>({});
  const [reqOpen, setReqOpen] = useState<Record<string, boolean>>({});
  const loadReqs = useCallback(async () => {
    const { data, error } = await sb().from('client_requests').select('*').eq('thread_id', t.id).order('created_at');
    if (error) return;
    setReqs(data || []);
    if (data?.length) {
      const { data: its } = await sb().from('client_request_items').select('*').in('request_id', data.map((r: any) => r.id));
      const by: Record<string, any[]> = {}; (its || []).forEach((i: any) => { (by[i.request_id] ||= []).push(i); }); setReqItems(by);
    }
  }, [t.id]);
  useEffect(() => { setReqs([]); loadReqs(); }, [loadReqs]);
  useEffect(() => {
    if (!reqs.length) return;
    const ch = sb().channel('thr-' + t.id)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'client_requests', filter: `thread_id=eq.${t.id}` }, loadReqs)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'client_request_items' }, loadReqs)
      .subscribe();
    return () => { sb().removeChannel(ch); };
  }, [t.id, reqs.length, loadReqs]);
  // The client's latest answer after an open request went out gets a "which documents arrived?" box.
  const firmDomains = new Set(mailboxes.map((m: any) => String(m.email).split('@')[1]?.toLowerCase()));
  const openReq = reqs.find(r => ['waiting', 'replied', 'no_response'].includes(r.status) && r.sent_at);
  const answerId = openReq ? [...msgs].reverse().find(m => !m.is_outbound && (!m.status || m.status === 'sent')
    && !firmDomains.has(String(m.from_email || '').split('@')[1]?.toLowerCase()) && m.sent_at >= openReq.sent_at)?.id : null;
  // Scheduled / failed emails on this conversation
  const [editing, setEditing] = useState<null | { id: string; at?: string; to?: string; cc?: string; body?: string; subject?: string; kind: 'time' | 'edit' }>(null);
  const [laterOpen, setLaterOpen] = useState(false);
  const [laterAt, setLaterAt] = useState(toLocalInput(sendLaterPresets(new Date())[0].at));
  const msgAction = async (m: any, action: string, extra: any = {}) => {
    if (action === 'cancel' && !confirm('Cancel this email? It will not be sent.')) return;
    if ((action === 'retry' || action === 'send_now') && /stopped while sending/i.test(m.last_error || '')) {
      if (!confirm('Kaarbon may have sent this already. Check Sent in Gmail first. Send it again?')) return;
      extra = { ...extra, confirm: true };
    }
    try {
      const r = await outbox(m.id, action, extra);
      toast(action === 'cancel' ? 'Email cancelled.' : action === 'reschedule' ? `Rescheduled for ${fmtAt(extra.at)} ${TZ_LABEL}.` : action === 'edit' ? 'Changes saved.' : 'Sent.');
      setEditing(null);
      if (r.threadGone) { onBack(); onRefresh(t.id); } else { load(); onRefresh(t.id); loadReqs(); }
      refreshCounts();
    } catch (e: any) { toast(e.message); }
  };

  useEffect(() => {
    const ch = sb().channel('th-' + t.id)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'messages', filter: `thread_id=eq.${t.id}` }, load)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'thread_comments', filter: `thread_id=eq.${t.id}` }, load)
      .subscribe();
    return () => { sb().removeChannel(ch); };
  }, [t.id, load]);

  const sent = msgs.filter(m => !m.status || m.status === 'sent');
  const ownEmails = new Set(mailboxes.map((m: any) => String(m.email).toLowerCase()));
  const notOwn = (e?: string | null) => !!e && !ownEmails.has(e.toLowerCase());
  const lastIn = [...sent].reverse().find(m => !m.is_outbound);
  const ext = Array.from(new Set(sent.filter(m => !m.is_outbound).flatMap(m => [m.fwd_from_email, m.from_email]).filter(notOwn)));
  // The client of a forward first; the teammate who forwarded it is always offered too.
  const targets = replyTargets(lastIn).filter(x => x.via || notOwn(x.email));
  const lastOut = [...sent].reverse().find(m => m.is_outbound);
  // Sending IDs: this conversation's mailbox, then your own, then the rest.
  const fromChoices = [...mailboxes].sort((a: any, b: any) => {
    const r = (m: any) => (m.id === t.mailbox_id ? 0 : String(m.email).toLowerCase() === String(me?.email || '').toLowerCase() ? 1 : 2);
    return r(a) - r(b) || String(a.label || a.email).localeCompare(String(b.label || b.email));
  });
  const mbLabel = (m: any) => (m?.label || m?.display_name) && (m.label || m.display_name) !== m.email ? `${m.label || m.display_name} <${m.email}>` : m?.email;
  const fromBox: any = mailboxes.find((m: any) => m.id === from);
  const threadBox: any = mailboxes.find((m: any) => m.id === t.mailbox_id);

  // Optimistic: the screen changes at once; the database confirms in the background.
  const upd = async (patch: any, msg?: string) => {
    onPatch(t.id, patch);
    const { error } = await sb().from('threads').update(patch).eq('id', t.id);
    if (error) { toast('Could not save: ' + error.message); onRefresh(t.id); return; }
    if (msg) toast(msg);
    refreshCounts();
  };
  const move = (dest: string) => onMove([t.id], dest);

  const startCompose = (mode: 'reply' | 'all' | 'fwd' | 'note') => {
    setCmp(mode);
    if (mode === 'note') { setBody(''); return; }
    // A forwarded email is answered to the client inside it, not the teammate who forwarded it.
    const replyTo = targets[0]?.email || (lastOut?.to_emails || []).find(notOwn) || '';
    const everyone = Array.from(new Set([...(targets.length ? [targets[0].email] : []), ...ext, ...(lastIn?.to_emails || []), ...(lastIn?.cc_emails || [])].filter(notOwn)));
    setTo(mode === 'fwd' ? '' : mode === 'all' ? Array.from(new Set([replyTo, ...everyone].filter(Boolean))).join(', ') : replyTo);
    setCc(''); setShowCc(false);
    // Keep answering from the ID the last reply went out from.
    const prev = lastOut && (mailboxes.find((m: any) => m.id === lastOut.send_mailbox_id) || mailboxes.find((m: any) => String(m.email).toLowerCase() === String(lastOut.from_email || '').toLowerCase()));
    setFrom(prev?.id || t.mailbox_id);
    setCcShared(true);
    setBody(t.draft || '');
  };

  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      const tg = e.target as HTMLElement;
      if (e.key === 'r' && !tg.closest('input,textarea,select') && !e.metaKey && !e.ctrlKey) { e.preventDefault(); startCompose('reply'); }
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  });

  const send = async (action: 'send' | 'sendclr' | 'sched' | 'draft', when?: Date) => {
    if (action === 'draft') { await upd({ draft: body }, 'Draft saved'); setCmp(null); return; }
    if (action === 'sched') { const bad = checkSendAt(when || new Date(0), new Date()); if (bad) return toast(bad); }
    setBusy(true);
    const r = await fetch(`/api/threads/${t.id}/send`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mode: cmp, from, to, cc, ccShared, body, action, at: (when || at9(1)).toISOString() })
    });
    const j = await r.json().catch(() => ({}));
    setBusy(false);
    if (!r.ok) return toast(j.error || 'Sending failed');
    const via = from !== t.mailbox_id && fromBox ? ` from ${fromBox.email}` : '';
    toast((action === 'sched' ? `Scheduled for ${fmtAt(when!)} ${TZ_LABEL}` : action === 'sendclr' ? 'Sent and cleared' : 'Sent') + via);
    setCmp(null); setBody(''); setLaterOpen(false);
    load();
    if (action === 'send') onRefresh(t.id);
    else onPatch(t.id, { folder: action === 'sched' ? 'scheduled' : 'cleared', draft: '' });
    refreshCounts();
  };

  const postNote = async () => {
    if (!body.trim()) return;
    const { error } = await sb().from('thread_comments').insert({ thread_id: t.id, author: me.id, body: body.trim() });
    if (error) return toast('Could not post: ' + error.message);
    const ms = people.filter(p => body.includes('@' + (p.full_name || '').split(' ')[0]));
    toast(ms.length ? ms.map(p => p.full_name).join(', ') + ' mentioned' : 'Comment added');
    setCmp(null); setBody(''); load();
  };

  const client = clients.find(c => c.id === t.client_id);
  // For a teammate's forward the real sender is the client inside it. Never offer a
  // rule for the firm's own addresses: that would sort the team's own mail to a client.
  const ownDomains = new Set(mailboxes.map((m: any) => domainOf(m.email)));
  const rawSender = (lastIn?.fwd_from_email || lastIn?.from_email || '').toLowerCase();
  const sender = ownDomains.has(domainOf(rawSender)) ? '' : rawSender;
  const senderName = lastIn?.fwd_from_email ? (lastIn?.fwd_from_name || sender) : (lastIn?.from_name || sender);
  const senderDomain = sender ? domainOf(sender) : '';
  const pendingClient = pending ? clients.find(c => c.id === pending) : null;
  const knownSender = !!client && (client.email?.toLowerCase() === sender || (client.email_domains || []).includes(senderDomain) || knownSenders.has(sender));

  // Is this sender already one of the client's people? Then no need to offer a rule.
  useEffect(() => {
    if (!client?.id || !sender) return;
    let alive = true;
    sb().from('contacts').select('id').ilike('email', sender).eq('client_id', client.id).limit(1)
      .then(({ data }: any) => { if (alive && data?.length) setKnownSenders(s => new Set(s).add(sender)); });
    return () => { alive = false; };
  }, [client?.id, sender]);

  // Sort this email to a client, optionally remembering the sender or the whole domain
  // so future (and other unsorted) mail goes there automatically.
  const sortTo = async (target: any, kind: 'one' | 'sender' | 'domain') => {
    setRuleBusy(true);
    try {
      if (kind === 'domain') {
        const domains = Array.from(new Set([...(target.email_domains || []), senderDomain]));
        const { error } = await sb().from('clients').update({ email_domains: domains }).eq('id', target.id);
        if (error) throw error;
        setClients(cs => cs.map(c => (c.id === target.id ? { ...c, email_domains: domains } : c)));
      } else if (kind === 'sender') {
        const { data: found } = await sb().from('contacts').select('id,client_id').ilike('email', sender).limit(1);
        const { error } = found?.[0]
          ? await sb().from('contacts').update({ client_id: target.id }).eq('id', found[0].id)
          : await sb().from('contacts').insert({ name: senderName, email: sender, client_id: target.id });
        if (error) throw error;
        setKnownSenders(s => new Set(s).add(sender));
      }
      if (kind !== 'one') forgetClients();
      setPending(null);
      if (t.client_id !== target.id) await upd({ client_id: target.id });
      let more = 0;
      if (kind !== 'one') { const { data } = await sb().rpc('sort_unsorted_threads', { p_client: target.id }); more = data || 0; }
      toast(kind === 'one' ? `Sorted to ${target.name}`
        : `Sorted to ${target.name}. ${kind === 'domain' ? 'Everything from @' + senderDomain : 'Future emails from ' + sender} will go there automatically` + (more ? ` (${more} more sorted now)` : '') + '.');
      refreshCounts();
    } catch (e: any) {
      const m = String(e?.message || e);
      toast('Could not sort: ' + (m.includes('email_domains') || m.includes('sort_unsorted') ? 'run the database update 20261217140000_client_sorting.sql first' : m));
    } finally { setRuleBusy(false); }
  };

  const mbx = mailboxes.find((m: any) => m.id === t.mailbox_id);
  const parts = Array.from(new Set([t.assignee, ...notes.map(n => n.author)].filter(p => p && p !== me?.id)));
  const pname = (id: string) => people.find(p => p.id === id)?.full_name || 'Someone';
  // Who assigned it and when are stamped by the database; show them at once here.
  const assign = async (id: string | null) => {
    document.querySelectorAll('details.asg[open]').forEach(d => d.removeAttribute('open'));
    if (id === (t.assignee || null)) return;
    onPatch(t.id, { assignee: id, assigned_by: id ? me?.id : null, assigned_at: id ? new Date().toISOString() : null });
    const { error } = await sb().from('threads').update({ assignee: id }).eq('id', t.id);
    if (error) { toast('Could not assign: ' + error.message); onRefresh(t.id); return; }
    toast(id ? (id === me?.id ? 'Assigned to you' : 'Assigned to ' + pname(id) + ' · it is now in their Assigned to me') : 'Unassigned');
    refreshCounts();
  };
  const assignedWhen = t.assigned_at ? rel(t.assigned_at) : '';

  return (
    <>
      <div className="tv">
        <div className="tvb">
          <button className="bk" onClick={onBack}>← Back</button>
          <button className="ra" onClick={() => startCompose('all')}><Ic k="rall" />Reply to all</button>
          <button className="ib" title="Reply" aria-label="Reply" onClick={() => startCompose('reply')}><Ic k="reply" /></button>
          <button className="ib" title="Forward" aria-label="Forward" onClick={() => startCompose('fwd')}><Ic k="fwd" /></button>
          <button className="ib" title="Internal comment" aria-label="Internal comment" onClick={() => startCompose('note')}><Ic k="note" /></button>
          <span className="sp" />
          <details className="mn2 asg"><summary className={'ib' + (t.assignee ? ' on' : '')} title={t.assignee ? 'Assigned to ' + pname(t.assignee) : 'Assign'} aria-label="Assign">
            {t.assignee ? <Av name={pname(t.assignee)} /> : <Ic k="user" />}</summary>
            <div className="menu">
              <span className="mhd">Assign to</span>
              {me && <button onClick={() => assign(me.id)} className={t.assignee === me.id ? 'on' : ''}><Av name={me.full_name || 'Me'} />Me</button>}
              {people.filter(p => p.id !== me?.id).map(p => <button key={p.id} onClick={() => assign(p.id)} className={t.assignee === p.id ? 'on' : ''}><Av name={p.full_name || p.email} />{p.full_name || p.email}</button>)}
              {t.assignee && <button onClick={() => assign(null)}>Unassign</button>}
            </div></details>
          <button className="ib" title="Create work" aria-label="Create work" onClick={() => setMk(true)}><Ic k="brief" /></button>
          <details className="mn2"><summary className="ib" title="Snooze" aria-label="Snooze"><Ic k="clock" /></summary>
            <div className="menu">
              <button onClick={() => move('3h')}>In 3 hours</button>
              <button onClick={() => move('tm')}>Tomorrow 9:00</button>
              <button onClick={() => move('nw')}>Next Monday 9:00</button>
            </div></details>
          <button className={'ib ' + (t.notify !== 'off' ? 'on' : '')} title="Notify me" aria-label="Notify me" onClick={() => upd({ notify: t.notify === 'off' ? 'all' : 'off' }, t.notify === 'off' ? 'Notifications on' : 'Notifications off')}><Ic k="bell" /></button>
          <button className={'ib ' + (t.pinned ? 'on' : '')} title="Bookmark" aria-label="Bookmark" onClick={() => upd({ pinned: !t.pinned }, t.pinned ? 'Bookmark removed' : 'Bookmarked')}><Ic k="book" /></button>
          <button className={'ib ' + (t.my_week ? 'on' : '')} title="Add to My Week" aria-label="Add to My Week" onClick={() => upd({ my_week: t.my_week ? null : today() }, t.my_week ? 'Removed from My Week' : 'Added to My Week')}><Ic k="todo" /></button>
          <details className="mn2"><summary className="ib" title="More" aria-label="More actions"><Ic k="more" /></summary>
            <div className="menu">
              <button onClick={async () => { onBack(); await upd({ unread: true }, 'Marked unread'); }}>Mark unread</button>
              {t.folder !== 'low' && <button onClick={() => move('low')}>Move to Low priority</button>}
              {t.folder !== 'inbox' && <button onClick={() => move('inbox')}>Move to Triage</button>}
              <button onClick={() => setMk(true)}>Create work from email</button>
            </div></details>
          <button className={'ib narrowonly ' + (side ? 'on' : '')} title="Details" aria-label="Show details" aria-expanded={side} onClick={() => setSide(s => !s)}><Ic k="panel" /></button>
          {t.folder !== 'cleared' && <button className="pri" onClick={() => move('cleared')}><Ic k="check" />Clear</button>}
        </div>

        <div className="tvh">
          {t.labels?.length > 0 && <div className="btns" style={{ marginBottom: 8 }}>{t.labels.map((l: string) => <LabelChip key={l} l={l} />)}</div>}
          <h3>{t.subject}</h3>
          <div className="btns">
            {client ? <a className="chip" href={`/contacts?c=${client.id}`}>{client.name}</a> : <span className="chip">Unsorted</span>}
            {t.work_items && <a className="chip" href={`/work?open=${t.work_items.id}`}><Ic k="brief" />{t.work_items.title}</a>}
            {t.folder === 'later' && t.snooze_until && <span className="chip"><Ic k="clock" />Returns {fut(t.snooze_until)}</span>}
          {mbx && <span className="chip" title="Mailbox"><Ic k="inbox" />{mbx.label || mbx.email}</span>}
          {t.assignee && <span className="chip asgchip" title={t.assigned_by ? `Assigned by ${pname(t.assigned_by)} ${assignedWhen}` : undefined}><Av name={pname(t.assignee)} />{t.assignee === me?.id ? 'Assigned to you' : 'Assigned to ' + pname(t.assignee)}</span>}</div>
        </div>

        {!loaded && (
          <div className="msg sk-msg" aria-busy="true" aria-label="Loading email">
            <div className="mh"><span className="sk sk-av" /><div className="who"><div className="sk sk-line w40" /><div className="sk sk-line w60" /></div></div>
            <div className="mbd">{t.snippet ? <p className="mu" style={{ margin: '0 0 10px' }}>{decodeEntities(t.snippet)}</p> : null}<div className="sk sk-line w90" /><div className="sk sk-line w70" /></div>
          </div>
        )}
        {reqs.filter(r => r.status !== 'cancelled').map(r => {
          const its = reqItems[r.id] || [];
          // When the client's answer is waiting to be ticked, keep this short so the answer is in view.
          const compact = !reqOpen[r.id] && (answerId && openReq?.id === r.id || ['complete'].includes(r.status));
          return (
            <div key={r.id} className={'rq-inpane' + (compact ? ' compact' : '')}>
              <div className="rq-inpane-h">
                <Ic k="check" /><b>Document request</b>
                {compact && <><span className={'st ' + (STATUS[r.status]?.[1] || '')}>{STATUS[r.status]?.[0]}</span><span className="mu sm">{its.filter((i: any) => i.done).length} of {its.length} received</span></>}
                {!compact && <span className="mu sm">{r.subject}</span>}
                <button className="lk sm" onClick={() => setReqOpen(o => ({ ...o, [r.id]: !compact ? false : true }))}>{compact ? 'Details' : answerId && openReq?.id === r.id ? 'Hide details' : ''}</button>
                <Link className="lk sm" href={`/requests?t=${r.status === 'complete' ? 'done' : r.status === 'no_response' ? 'no_response' : r.status}&id=${r.id}`}>All requests</Link>
              </div>
              {!compact && <RequestCard req={r} items={its} onChanged={() => { loadReqs(); refreshCounts(); }} toast={toast} people={people} showOpen={false} />}
            </div>
          );
        })}
        {msgs.map((m, i) => {
          const last = i === msgs.length - 1;
          const isOpen = last || exp[m.id];
          const nm = m.is_outbound ? (m.from_name || 'Me') : m.fwd_from_email ? `${m.fwd_from_name || m.fwd_from_email} via ${(m.from_name || m.from_email).split(' ')[0]}` : (m.from_name || m.from_email);
          if (!isOpen) return (
            <div key={m.id} className="msg cl" onClick={() => setExp(x => ({ ...x, [m.id]: true }))}>
              <Av name={nm} /><b>{nm}</b><span className="sn mu">{decodeEntities(m.snippet) || m.body_text}</span><span className="tm">{fut(m.sent_at)}</span>
            </div>
          );
          return (
            <div key={m.id} className="msg">
              <div className="mh">
                <Av name={nm} />
                <div className="who"><div className="who1"><b>{nm}</b> <span className="mu">{m.from_email}</span></div><div className="who2">to {(m.to_emails || []).join(', ') || '—'}{m.cc_emails?.length ? ` · cc ${m.cc_emails.join(', ')}` : ''}</div></div>
                <span className={'tm' + (m.status === 'failed' ? ' err' : '')} title={m.status === 'sent' ? rel(m.sent_at) : undefined}>{m.status === 'scheduled' ? 'Scheduled · ' + fmtAt(m.sent_at) : m.status === 'failed' ? 'Not sent' : m.status === 'sending' ? 'Sending…' : fut(m.sent_at)}</span>
                {m.body_html && <button className="lk" title={plain[m.id] ? 'Show the email with its design' : 'Show only the text'} onClick={() => setPlain(h => ({ ...h, [m.id]: !h[m.id] }))}>{plain[m.id] ? 'Original' : 'Plain text'}</button>}
                {!last && <button className="lk" aria-label="Collapse" onClick={() => setExp(x => ({ ...x, [m.id]: false }))}><Ic k="up" /></button>}
              </div>
              {(m.status === 'scheduled' || m.status === 'failed') && (
                <div className={'schedbar' + (m.status === 'failed' ? ' bad' : '')}>
                  <Ic k={m.status === 'failed' ? 'bell' : 'clock'} />
                  <span>{m.status === 'failed' ? <>Not sent: {m.last_error || 'Gmail did not accept it.'}</> : <>Goes out <b>{fmtAt(m.sent_at)} {TZ_LABEL}</b>{m.request_id ? ' · document request' : ''}</>}</span>
                  <span className="sp" />
                  {m.status === 'failed'
                    ? <button className="pri" onClick={() => msgAction(m, 'retry')}>Try again</button>
                    : <button className="pri" onClick={() => msgAction(m, 'send_now')}>Send now</button>}
                  <button onClick={() => setEditing({ id: m.id, kind: 'time', at: toLocalInput(new Date(Math.max(Date.now() + 3_600_000, Date.parse(m.sent_at)))) })}>Change time</button>
                  <button onClick={() => setEditing({ id: m.id, kind: 'edit', to: (m.to_emails || []).join(', '), cc: (m.cc_emails || []).join(', '), body: m.body_text, subject: String(t.gmail_thread_id || '').startsWith('pending:') ? t.subject : undefined })}>Edit</button>
                  <button className="danger" onClick={() => msgAction(m, 'cancel')}>Cancel</button>
                </div>
              )}
              {editing?.id === m.id && (
                <div className="cmp schedit">
                  {editing.kind === 'time' ? (
                    <>
                      <b>Change when it goes out</b>
                      <div className="later">{sendLaterPresets(new Date()).map(p => <button type="button" key={p.label} className={'pill' + (toLocalInput(p.at) === editing.at ? ' on' : '')} onClick={() => setEditing({ ...editing, at: toLocalInput(p.at) })}>{p.label}<small>{fmtAt(p.at)}</small></button>)}</div>
                      <label>Date and time ({TZ_LABEL})<input type="datetime-local" value={editing.at} min={toLocalInput(new Date(Date.now() + 120000))} onChange={e => setEditing({ ...editing, at: e.target.value })} /></label>
                      <div className="btns"><button className="pri" onClick={() => msgAction(m, 'reschedule', { at: fromLocalInput(editing.at!).toISOString() })}>Save time</button><button onClick={() => setEditing(null)}>Close</button></div>
                    </>
                  ) : (
                    <>
                      <b>Edit the scheduled email</b>
                      {editing.subject !== undefined && <label>Subject<input value={editing.subject} onChange={e => setEditing({ ...editing, subject: e.target.value })} /></label>}
                      <label>To<input value={editing.to} onChange={e => setEditing({ ...editing, to: e.target.value })} /></label>
                      <label>Cc<input value={editing.cc} onChange={e => setEditing({ ...editing, cc: e.target.value })} /></label>
                      <textarea value={editing.body} onChange={e => setEditing({ ...editing, body: e.target.value })} aria-label="Message" rows={8} />
                      <div className="btns"><button className="pri" onClick={() => msgAction(m, 'edit', { to: editing.to, cc: editing.cc, body: editing.body, subject: editing.subject })}>Save changes</button><button onClick={() => setEditing(null)}>Close</button></div>
                    </>
                  )}
                </div>
              )}
              {m.fwd_from_email && <div className="fwdban"><Ic k="fwd" /><span>Forwarded by <b>{(m.from_name || m.from_email).split(' ')[0]}</b> · from client <b>{m.fwd_from_name || m.fwd_from_email}</b> <span className="mu">&lt;{m.fwd_from_email}&gt;</span></span></div>}
              {m.is_outbound && m.created_by && <div className="sentby mu sm">{m.status === 'scheduled' ? 'Scheduled' : m.status === 'failed' ? 'Written' : 'Sent'} by {pname(m.created_by)}{m.from_email && threadBox && m.from_email.toLowerCase() !== String(threadBox.email).toLowerCase() ? ` from ${m.from_email}` : ''}</div>}
              <EmailBody m={m} plain={!!plain[m.id]} forwarded={!!m.fwd_from_email || /^\s*(fwd?|fw)\s*:/i.test(t.subject || '')} />
              {realFiles(m.attachments).length > 0 && <div className="atts">{realFiles(m.attachments).map((a: any) => (
                <a key={a.id} className="chip" href={`/api/attachments?m=${m.id}&a=${encodeURIComponent(a.id)}`} target="_blank" rel="noreferrer"><Ic k="file" /><span className="attn">{a.name}</span>{a.size ? <small>{fileSize(a.size)}</small> : null}</a>
              ))}</div>}
              {m.id === answerId && openReq && (
                <ReceivedBox key={openReq.id + m.id} req={openReq} items={reqItems[openReq.id] || []} who={(m.from_name || m.from_email).split(' ')[0]}
                  attachments={realFiles(m.attachments)} onChanged={() => { loadReqs(); refreshCounts(); }} toast={toast} />
              )}
            </div>
          );
        })}

        {notes.map(n => (
          <div key={n.id} className="note"><span className="sm mu">Internal comment · {pname(n.author)} · {rel(n.created_at)}</span><br />{n.body}</div>
        ))}

        {cmp === 'note' && (
          <div className="cmp"><b>Internal comment</b><span className="sm mu">Only your team sees this. Type @Name to mention someone.</span>
            <textarea value={body} onChange={e => setBody(e.target.value)} autoFocus aria-label="Comment" />
            <div className="btns"><button className="pri" onClick={postNote}>Post comment</button><button onClick={() => setCmp(null)}>Cancel</button></div></div>
        )}
        {cmp && cmp !== 'note' && (
          <div className="cmp"><b>{cmp === 'fwd' ? 'Forward' : cmp === 'all' ? 'Reply to all' : 'Reply'}</b>
            <label className="cfrom">From
              {fromChoices.length > 1
                ? <select value={from} onChange={e => setFrom(e.target.value)} aria-label="Send from">
                    {fromChoices.map((m: any) => <option key={m.id} value={m.id}>{mbLabel(m)}{m.id === t.mailbox_id ? ' · this conversation' : String(m.email).toLowerCase() === String(me?.email || '').toLowerCase() ? ' · you' : ''}</option>)}
                  </select>
                : <span className="cval">{mbLabel(fromBox || threadBox)}</span>}
            </label>
            {cmp === 'reply' && targets.length > 1 && (
              <div className="rto" role="group" aria-label="Reply to">
                <span className="sm mu">Reply to</span>
                {targets.map(x => (
                  <button key={x.email} type="button" className={'pill' + (to.trim().toLowerCase() === x.email ? ' on' : '')} onClick={() => setTo(x.email)} title={x.email}>
                    {x.via ? `${x.label.split(' ')[0]} (forwarded it)` : `${x.label} (client)`}
                  </button>
                ))}
              </div>
            )}
            <label>To<input value={to} onChange={e => setTo(e.target.value)} placeholder="name@example.com, another@example.com" />
              {!showCc && <button type="button" className="lk ccbtn" onClick={() => setShowCc(true)}>Cc</button>}</label>
            {showCc && <label>Cc<input value={cc} onChange={e => setCc(e.target.value)} placeholder="Copy someone" autoFocus /></label>}
            {from !== t.mailbox_id && threadBox && fromBox && cmp !== 'fwd' && (
              <label className="ccs"><input type="checkbox" checked={ccShared} onChange={e => setCcShared(e.target.checked)} />
                <span>Cc {threadBox.email} so the reply comes back to this conversation</span></label>
            )}
            <textarea value={body} onChange={e => setBody(e.target.value)} autoFocus aria-label="Message" />
            <div className="btns">
              <button className="pri" disabled={busy} onClick={() => send('send')}><Ic k="send" />{busy ? 'Sending…' : 'Send'}</button>
              <button disabled={busy} onClick={() => send('sendclr')}>Send and clear</button>
              <button disabled={busy} onClick={() => setLaterOpen(v => !v)} aria-expanded={laterOpen}><Ic k="clock" />Send later</button>
              <button disabled={busy} onClick={() => send('draft')}>Save draft</button>
              <button onClick={() => { setCmp(null); setLaterOpen(false); }}>Discard</button>
            </div>
            {laterOpen && (
              <div className="later">
                {sendLaterPresets(new Date()).map(p => <button type="button" key={p.label} className={'pill' + (toLocalInput(p.at) === laterAt ? ' on' : '')} onClick={() => setLaterAt(toLocalInput(p.at))}>{p.label}<small>{fmtAt(p.at)}</small></button>)}
                <label>Date and time ({TZ_LABEL})<input type="datetime-local" value={laterAt} min={toLocalInput(new Date(Date.now() + 120000))} onChange={e => setLaterAt(e.target.value)} /></label>
                <button className="pri" disabled={busy} onClick={() => send('sched', fromLocalInput(laterAt))}><Ic k="clock" />Schedule for {fmtAt(fromLocalInput(laterAt))}</button>
              </div>
            )}</div>
        )}
      </div>

      <aside className={'tc' + (side ? ' open' : '')}>{side && <button className="sb-ic narrowonly tc-x" onClick={() => setSide(false)} aria-label="Close details">×</button>}<div className="pr">
        <h4>Notify me</h4>
        <select value={t.notify || 'all'} onChange={e => upd({ notify: e.target.value }, 'Saved')} aria-label="Notify me">
          <option value="all">New emails and comments</option><option value="cm">Comments only</option><option value="off">Off</option>
        </select>
        <h4>Label</h4>
        <div className="btns" style={{ marginBottom: 6 }}>{(t.labels || []).map((l: string) => <LabelChip key={l} l={l} onRemove={() => upd({ labels: t.labels.filter((x: string) => x !== l) })} />)}</div>
        <select value="" onChange={e => e.target.value && upd({ labels: [...(t.labels || []), e.target.value] }, 'Label added')} aria-label="Add label">
          <option value="">Add label…</option>{LABELS.filter(l => !(t.labels || []).includes(l)).map(l => <option key={l}>{l}</option>)}
        </select>
        <h4>My week</h4>
        {t.my_week ? <p>Planned for {new Date(t.my_week + 'T00:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })} · <button className="lk" onClick={() => upd({ my_week: null })}>Remove</button></p>
          : <button className="lk" onClick={() => upd({ my_week: today() }, 'Added to My Week')}>Add to My Week</button>}
        <h4>Assignment</h4>
        <select value={t.assignee || ''} onChange={e => assign(e.target.value || null)} aria-label="Assign conversation">
          <option value="">{t.assignee ? 'Unassign' : 'Not assigned'}</option>{people.map(p => <option key={p.id} value={p.id}>{p.id === me?.id ? `${p.full_name} (me)` : p.full_name}</option>)}
        </select>
        {t.assignee && t.assigned_by && <p className="mu sm" style={{ margin: '6px 0 0' }}>Assigned by {t.assigned_by === me?.id ? 'you' : pname(t.assigned_by)}{assignedWhen ? ' · ' + assignedWhen : ''}</p>}
        <h4>Client</h4>
        {client ? <p style={{ marginBottom: 6 }}>Sorted to <a href={`/contacts?c=${client.id}`}>{client.name}</a></p> : <p className="mu" style={{ marginBottom: 6 }}>Not sorted to a client</p>}
        <select value={pending || ''} onChange={e => setPending(e.target.value || null)} aria-label="Sort to client">
          <option value="">{client ? 'Move to another client…' : 'Sort to client…'}</option>
          {clients.filter(c => c.id !== t.client_id).map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
        {pendingClient && (
          <div className="rule" role="group" aria-label={`Sort to ${pendingClient.name}`}>
            <span className="sm mu">Sort to <b>{pendingClient.name}</b>:</span>
            <button className="pri" disabled={ruleBusy} onClick={() => sortTo(pendingClient, 'one')}>Just this email</button>
            {sender && <button disabled={ruleBusy} onClick={() => sortTo(pendingClient, 'sender')}>This and all future emails from {sender}</button>}
            {sender && senderDomain && !PUBLIC_DOMAINS.has(senderDomain) && (
              <button disabled={ruleBusy} onClick={() => sortTo(pendingClient, 'domain')}>Everything from @{senderDomain}</button>
            )}
            <button className="lk" onClick={() => setPending(null)}>Cancel</button>
          </div>
        )}
        {!pendingClient && client && sender && !knownSender && (
          <div className="rule">
            <span className="sm mu">Sort future emails to {client.name} automatically:</span>
            <button disabled={ruleBusy} onClick={() => sortTo(client, 'sender')}>From {sender}</button>
            {senderDomain && !PUBLIC_DOMAINS.has(senderDomain) && !(client.email_domains || []).includes(senderDomain) && (
              <button disabled={ruleBusy} onClick={() => sortTo(client, 'domain')}>From everyone at @{senderDomain}</button>
            )}
          </div>
        )}
        <h4>Visibility</h4>
        <p className="mu">{parts.length ? 'Shared with ' + parts.map(pname).join(', ') + '.' : 'There are no colleagues participating in this email conversation.'}</p>
        {client && <>
          <h4>Client details</h4><p><b>{client.name}</b><br /><span className="mu sm">{client.kind}{client.gstin ? ' · GSTIN ' + client.gstin : ''}</span></p>
          <h4>Open work</h4>{work.length ? work.map(w => <p key={w.id} style={{ margin: '0 0 6px' }}><a href={`/work?open=${w.id}`}>{w.title}</a></p>) : <p className="mu">None</p>}
        </>}
      </div></aside>

      {mk && <CreateWork thread={t} clients={clients} onClose={() => setMk(false)} onDone={() => { setMk(false); onRefresh(t.id); }} />}
    </>
  );
}
