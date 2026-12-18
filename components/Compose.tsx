'use client';
// New email or document request, sent now, later, or every month.
// Built to be used without training: simple steps, plain words, a live preview,
// and the advanced reminder settings tucked behind "Change".
import { useEffect, useMemo, useRef, useState } from 'react';
import { sb } from '@/lib/supabase/client';
import { Ic } from './icons';
import {
  REQUEST_TEMPLATES, fillPlaceholders, requestEmail, sendLaterPresets, checkSendAt,
  parseEmails, localDate, addDays, prettyDate, nextMonthlyRun, TZ_LABEL, MAX_REMINDERS
} from '@/lib/requests';

export type ComposeOpts = { kind?: 'email' | 'request'; clientId?: string | null; to?: string; groupId?: string | null; repeat?: boolean };

const fmtAt = (d: Date) => d.toLocaleString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' });
const toLocalInput = (d: Date) => new Date(d.getTime() + 330 * 60000).toISOString().slice(0, 16);
const fromLocalInput = (v: string) => new Date(v + ':00+05:30');
const INSERTS: [string, string][] = [['{client}', 'Client name'], ['{contact}', 'Contact first name'], ['{last_month}', 'Last month'], ['{month}', 'This month'], ['{due_date}', 'Due date']];
const DUE_QUICK: [number, string][] = [[3, 'In 3 days'], [7, 'In 1 week'], [14, 'In 2 weeks']];

export function reminderSummary(o: { mode: string; every: number; max: number; stopOnReply: boolean; hasDue: boolean; followName: string }) {
  if (o.mode === 'off') return 'No reminders will be sent. If nothing arrives, follow up yourself.';
  const when = o.mode === 'urgent' ? 'every day' : o.mode === 'custom' ? `every ${o.every} day${o.every > 1 ? 's' : ''}`
    : o.hasDue ? '7 days before the due date, on the due date, and then every day if it is late' : 'every 3 days';
  const who = o.followName === 'you' ? 'it comes to you' : `it goes to ${o.followName}`;
  return `Kaarbon sends polite reminders ${when} (at 10:00 ${TZ_LABEL}, up to ${o.max} time${o.max > 1 ? 's' : ''})${o.stopOnReply ? ' and stops as soon as the client replies' : ' until every document is ticked'}. If there is still no reply, ${who}.`;
}

export default function Compose({ opts, onClose, me, people, mailboxes, groups, toast, onDone }: {
  opts: ComposeOpts; onClose: () => void; me: any; people: any[]; mailboxes: any[]; groups: { id: string; name: string }[];
  toast: (t: string) => void; onDone: () => void;
}) {
  const now = useMemo(() => new Date(), []);
  const [kind, setKind] = useState<'email' | 'request'>(opts.kind || 'email');
  const watched = mailboxes.filter((m: any) => m.sync_enabled !== false);
  const ownBox = mailboxes.find((m: any) => String(m.email).toLowerCase() === String(me?.email || '').toLowerCase());
  const [from, setFrom] = useState<string>((ownBox?.sync_enabled !== false && ownBox?.id) || watched[0]?.id || mailboxes[0]?.id || '');
  const [clients, setClients] = useState<any[]>([]);
  const [contacts, setContacts] = useState<any[]>([]);
  const [saved, setSaved] = useState<any[]>([]);
  const [clientId, setClientId] = useState<string>(opts.clientId || '');
  const [to, setTo] = useState(opts.to || '');
  const [cc, setCc] = useState('');
  const [showCc, setShowCc] = useState(false);
  const [subject, setSubject] = useState('');
  const [body, setBody] = useState('');
  const [tpl, setTpl] = useState('');
  const [items, setItems] = useState<string[]>(['']);
  const [due, setDue] = useState(addDays(localDate(now), 7));
  const [pickDue, setPickDue] = useState(false);
  const [mode, setMode] = useState<'gentle' | 'urgent' | 'custom' | 'off'>('gentle');
  const [every, setEvery] = useState(3);
  const [maxR, setMaxR] = useState(MAX_REMINDERS);
  const [note, setNote] = useState('');
  const [stopOnReply, setStopOnReply] = useState(true);
  const [followUp, setFollowUp] = useState<string>(me?.id || '');
  const [showRem, setShowRem] = useState(false);
  const [repeat, setRepeat] = useState(!!opts.repeat);
  const [target, setTarget] = useState<'client' | 'group'>(opts.groupId ? 'group' : 'client');
  const [groupId, setGroupId] = useState(opts.groupId || '');
  const [day, setDay] = useState(1);
  const [time, setTime] = useState('10:00');
  const [dueDays, setDueDays] = useState(7);
  const [firstNow, setFirstNow] = useState(false);
  const [when, setWhen] = useState<'now' | 'later'>('now');
  const [laterAt, setLaterAt] = useState(toLocalInput(sendLaterPresets(now)[0].at));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [showPreview, setShowPreview] = useState(false);
  const [showFrom, setShowFrom] = useState(false);
  const dirty = useRef(false);
  const lastField = useRef<HTMLInputElement | HTMLTextAreaElement | null>(null);
  const lastSetter = useRef<((v: string) => void) | null>(null);

  useEffect(() => {
    (async () => {
      const [{ data: cs }, { data: ps }, t] = await Promise.all([
        sb().from('clients').select('id,name,email').order('name'),
        sb().from('contacts').select('id,name,email,client_id').not('email', 'is', null).order('name'),
        sb().from('email_templates').select('*').order('name')
      ]);
      setClients(cs || []); setContacts(ps || []); setSaved(t.error ? [] : t.data || []);
    })();
  }, []);

  // Picking a client fills To with its email (or its first contact's), if To is still empty.
  const clientOf = (id: string) => clients.find(c => c.id === id);
  const contactFor = (email: string) => contacts.find(p => String(p.email).toLowerCase() === email.toLowerCase());
  const defaultTo = (id: string) => clientOf(id)?.email || contacts.find(p => p.client_id === id && p.email)?.email || '';
  const pickClient = (id: string) => {
    const old = defaultTo(clientId);
    setClientId(id);
    if (id && (!to.trim() || to.trim() === old)) setTo(defaultTo(id));
    dirty.current = true;
  };
  useEffect(() => { if (clientId && !to.trim() && clients.length) setTo(defaultTo(clientId)); /* eslint-disable-next-line */ }, [clients.length, contacts.length]);
  useEffect(() => {
    const first = parseEmails(to).ok[0];
    if (!first || clientId) return;
    const c = contactFor(first)?.client_id || clients.find(x => String(x.email || '').toLowerCase() === first)?.id;
    if (c) setClientId(c);
    // eslint-disable-next-line
  }, [to]);

  const builtIns = Object.entries(REQUEST_TEMPLATES).filter(([k]) => k !== 'custom');
  const savedOf = saved.filter(t => t.kind === kind);
  const useTemplate = (k: string) => {
    setTpl(k); dirty.current = true;
    if (k === 'blank') { setSubject(''); setBody(kind === 'request' ? 'Dear {contact},\n\n' : ''); if (kind === 'request') setItems(['']); return; }
    const s = savedOf.find(t => t.id === k);
    const t = s ? { subject: s.subject, message: s.message, items: s.items || [] } : REQUEST_TEMPLATES[k];
    if (!t) return;
    setSubject(t.subject); setBody(t.message);
    if (kind === 'request') setItems(t.items.length ? [...t.items] : ['']);
  };
  useEffect(() => { if (kind === 'request' && !subject && !body) useTemplate('gst'); /* eslint-disable-next-line */ }, [kind]);

  // Click-to-insert: puts "Client name" etc. where the cursor was.
  const track = (setter: (v: string) => void) => (e: React.FocusEvent<HTMLInputElement | HTMLTextAreaElement>) => { lastField.current = e.target; lastSetter.current = setter; };
  const insert = (token: string) => {
    const el = lastField.current, set = lastSetter.current;
    if (!el || !set || !document.body.contains(el)) { setBody(b => b + token); return; }
    const a = el.selectionStart ?? el.value.length, z = el.selectionEnd ?? a;
    const v = el.value.slice(0, a) + token + el.value.slice(z);
    set(v); dirty.current = true;
    requestAnimationFrame(() => { el.focus(); el.setSelectionRange(a + token.length, a + token.length); });
  };

  const addrs = parseEmails(to), ccs = parseEmails(cc);
  const firstTo = addrs.ok[0] || '';
  const contactName = contactFor(firstTo)?.name || null;
  const client = clientOf(clientId);
  const isSeries = kind === 'request' && repeat;
  const isGroup = isSeries && target === 'group';
  const cleanItems = items.map(x => x.trim()).filter(Boolean);
  const sendAt = !isSeries && when === 'later' ? fromLocalInput(laterAt) : null;
  const firstRun = nextMonthlyRun(day, time, now);
  const dueForPreview = isSeries ? addDays(localDate(firstRun), dueDays) : due;
  const ctx = { client: isGroup ? '[Client name]' : client?.name || null, contact: isGroup ? '[Name]' : contactName, now: isSeries ? firstRun : (sendAt || now), due: kind === 'request' ? dueForPreview : null };
  const fill = (t: string) => fillPlaceholders(t, ctx);
  const finalSubject = fill(subject);
  const finalBody = kind === 'request' ? requestEmail(fill(body), cleanItems.map(fill), dueForPreview) : fill(body);
  const fromBox = mailboxes.find((m: any) => m.id === from);
  const unwatched = fromBox && fromBox.sync_enabled === false;
  const followName = followUp === me?.id ? 'you' : people.find(p => p.id === followUp)?.full_name || 'you';
  const usesTokens = /\{(client|contact|month|last_month|year|due_date)\}/i.test(subject + body + items.join(' '));

  // What is still missing, in plain words. Send stays off until there is nothing left.
  const problems: string[] = [];
  if (!from) problems.push('Pick the email ID to send from.');
  if (!isGroup) {
    if (!addrs.ok.length) problems.push(kind === 'request' ? 'Pick the client or type their email.' : 'Add who it goes to.');
    if (addrs.bad.length) problems.push(`This email address looks wrong: ${addrs.bad.join(', ')}`);
  }
  if (ccs.bad.length) problems.push(`This Cc address looks wrong: ${ccs.bad.join(', ')}`);
  if (kind === 'request' && !cleanItems.length) problems.push('Add at least one document.');
  if (!subject.trim()) problems.push('Add a subject.');
  if (!body.trim()) problems.push('Write a message.');
  if (kind === 'request' && !isSeries && due && due < localDate(sendAt || now)) problems.push('The due date is before the request goes out.');
  if (isSeries && target === 'client' && !clientId) problems.push('Pick the client.');
  if (isGroup && !groupId) problems.push('Pick the client group.');
  if (!isGroup && !clientId && /\{client\}/i.test(subject + body + items.join(' '))) problems.push('Pick the client, so "Client name" can be filled in.');
  if (sendAt) { const bad = checkSendAt(sendAt, new Date()); if (bad) problems.push(bad); }
  if (mode === 'custom' && !(every >= 1 && every <= 30)) problems.push('Remind every 1 to 30 days.');
  if (kind === 'request' && unwatched) problems.push(`${fromBox.email} is switched off in Settings, so Kaarbon can't see the reply. Send from another ID.`);

  const close = () => {
    if (dirty.current && !busy && !confirm('Close without sending? What you wrote will be lost.')) return;
    onClose();
  };
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k);
  });

  const saveTemplate = async () => {
    const name = prompt('Name this template so the team can reuse it (e.g. "GST – monthly docs"):', tpl && savedOf.find(t => t.id === tpl)?.name || '');
    if (!name?.trim()) return;
    const row = { kind, name: name.trim(), subject, message: body, items: kind === 'request' ? cleanItems : [], created_by: me?.id };
    const existing = savedOf.find(t => t.name.trim().toLowerCase() === name.trim().toLowerCase());
    if (existing && !confirm(`A template called "${existing.name}" already exists. Replace it?`)) return;
    const { data, error } = existing
      ? await sb().from('email_templates').update(row).eq('id', existing.id).select('*').single()
      : await sb().from('email_templates').insert(row).select('*').single();
    if (error) return toast(/email_templates/.test(error.message) ? 'Run the database update 20261218120000_email_templates.sql first.' : 'Could not save: ' + error.message);
    setSaved(s => [...s.filter(t => t.id !== data.id), data].sort((a, b) => a.name.localeCompare(b.name)));
    setTpl(data.id);
    toast(`Template "${data.name}" saved for the whole team.`);
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (problems.length || busy) return;
    setBusy(true); setErr('');
    const payload: any = {
      kind: isSeries ? 'series' : kind, from, to: addrs.ok, cc: ccs.ok, clientId: target === 'client' ? clientId || null : null,
      subject: isSeries ? subject : finalSubject,
      ...(kind === 'email' ? { body: finalBody } : {
        message: isSeries ? body : fill(body), items: isSeries ? cleanItems : cleanItems.map(fill), due: isSeries ? null : due || null,
        reminderMode: mode, reminderEvery: mode === 'custom' ? every : null, reminderNote: note, maxReminders: maxR,
        stopOnReply, followUp: followUp || null
      }),
      ...(isSeries ? { groupId: isGroup ? groupId : null, day, time, dueDays, sendFirstNow: firstNow, to: isGroup ? [] : addrs.ok, name: fill(subject).slice(0, 120) } : { at: sendAt ? sendAt.toISOString() : null })
    };
    try {
      const r = await fetch('/api/compose', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) { setErr(j.error || 'Could not send. Nothing was sent.'); setBusy(false); return; }
      if (isSeries) toast(j.first ? `Monthly request saved. ${j.first.made} go${j.first.made === 1 ? 'es' : ''} out within 5 minutes${j.first.skipped?.length ? ` (no email address for ${j.first.skipped.join(', ')})` : ''}; next on ${fmtAt(new Date(j.nextRun))}.` : `Monthly request saved. First one goes out ${fmtAt(new Date(j.nextRun))}.`);
      else if (sendAt) toast(`${kind === 'request' ? 'Request' : 'Email'} scheduled for ${fmtAt(sendAt)} from ${fromBox?.email}`);
      else toast(kind === 'request' ? `Request sent to ${addrs.ok[0]}. ${mode === 'off' ? 'No reminders.' : 'Kaarbon will remind them.'}` : `Email sent to ${addrs.ok[0]}`);
      dirty.current = false;
      onDone(); onClose();
    } catch {
      setErr('Network problem: check your connection. Nothing was sent.'); setBusy(false);
    }
  };

  const presets = sendLaterPresets(new Date());
  const mark = () => { dirty.current = true; };
  const sendLabel = busy ? 'Working…' : isSeries ? (firstNow ? 'Save and send first now' : 'Save monthly request') : when === 'later' ? 'Schedule' : kind === 'request' ? 'Send request' : 'Send';
  const n = (k: number) => <span className="stepn" aria-hidden="true">{k}</span>;

  return (
    <div className="modal cmpx-wrap" role="dialog" aria-modal="true" aria-label={kind === 'request' ? 'Request documents' : 'New email'} onMouseDown={e => { if (e.target === e.currentTarget) close(); }}>
      <form className="cmpx simple" onSubmit={submit} onChange={mark}>
        <div className="cmpx-head">
          <div className="seg" role="tablist">
            <button type="button" role="tab" aria-selected={kind === 'email'} className={kind === 'email' ? 'on' : ''} onClick={() => setKind('email')}><Ic k="mail" />New email</button>
            <button type="button" role="tab" aria-selected={kind === 'request'} className={kind === 'request' ? 'on' : ''} onClick={() => setKind('request')}><Ic k="check" />Request documents</button>
          </div>
          <button type="button" className="ib" aria-label="Close" onClick={close}>×</button>
        </div>

        <div className="cmpx-steps">
          {/* 1. Who */}
          <section className="step">
            <h3>{n(1)}{isGroup ? 'Which clients?' : kind === 'request' ? 'Which client?' : 'Who is it for?'}</h3>
            {isSeries && (
              <div className="seg sm" style={{ marginBottom: 8 }}>
                <button type="button" className={target === 'client' ? 'on' : ''} onClick={() => setTarget('client')}>One client</button>
                <button type="button" className={target === 'group' ? 'on' : ''} onClick={() => setTarget('group')}>Everyone in a client group</button>
              </div>
            )}
            {isGroup ? (
              <>
                <select value={groupId} onChange={e => setGroupId(e.target.value)} aria-label="Client group"><option value="">Pick a client group…</option>{groups.map(g => <option key={g.id} value={g.id}>{g.name}</option>)}</select>
                <p className="hint">Each client gets their own email, to the client's email (or its first contact). Clients without an email address are skipped and shown on the Requests page.</p>
              </>
            ) : (
              <div className="who">
                <select value={clientId} onChange={e => pickClient(e.target.value)} aria-label="Client">
                  <option value="">{kind === 'request' ? 'Pick a client…' : 'Client (optional)…'}</option>
                  {clients.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
                <div className="to">
                  <span>To</span>
                  <input value={to} onChange={e => setTo(e.target.value)} list="cmpx-people" placeholder="name@client.com" aria-label="To" autoFocus={!opts.clientId && kind === 'email'} />
                  {!showCc && <button type="button" className="lk" onClick={() => setShowCc(true)}>+ Cc</button>}
                </div>
                {showCc && <div className="to"><span>Cc</span><input value={cc} onChange={e => setCc(e.target.value)} placeholder="Copy someone" list="cmpx-people" aria-label="Cc" autoFocus /></div>}
              </div>
            )}
            {isGroup && showCc && <div className="to"><span>Cc</span><input value={cc} onChange={e => setCc(e.target.value)} placeholder="Copy someone" aria-label="Cc" /></div>}
            <datalist id="cmpx-people">
              {contacts.map(p => <option key={p.id} value={p.email}>{p.name}</option>)}
              {clients.filter(c => c.email).map(c => <option key={'c' + c.id} value={c.email}>{c.name}</option>)}
            </datalist>
            <p className="from-line">
              Sending from <b>{fromBox?.email || '…'}</b>
              {!showFrom && mailboxes.length > 1 && <button type="button" className="lk" onClick={() => setShowFrom(true)}>change</button>}
            </p>
            {showFrom && (
              <select value={from} onChange={e => setFrom(e.target.value)} aria-label="Send from">
                {mailboxes.map((m: any) => <option key={m.id} value={m.id}>{m.label && m.label !== m.email ? `${m.label} – ${m.email}` : m.email}{m.id === ownBox?.id ? ' (you)' : ''}{m.sync_enabled === false ? ' (switched off)' : ''}</option>)}
              </select>
            )}
            {kind === 'email' && unwatched && <p className="hint warn">{fromBox.email} is switched off in Triage, so this email and any reply will not show in Kaarbon (it still sends).</p>}
          </section>

          {/* 2. What */}
          <section className="step">
            <h3>{n(2)}{kind === 'request' ? 'What documents do you need?' : 'Start from a template (optional)'}</h3>
            <div className="chips" role="group" aria-label="Templates">
              {kind === 'request' && builtIns.map(([k, t]) => <button type="button" key={k} className={'pill' + (tpl === k ? ' on' : '')} onClick={() => useTemplate(k)}>{t.name}</button>)}
              {savedOf.map(t => <button type="button" key={t.id} className={'pill saved' + (tpl === t.id ? ' on' : '')} onClick={() => useTemplate(t.id)} title="Saved by your team"><Ic k="book" />{t.name}</button>)}
              <button type="button" className={'pill' + (tpl === 'blank' ? ' on' : '')} onClick={() => useTemplate('blank')}>{kind === 'request' ? 'Start blank' : 'Blank'}</button>
            </div>
            {kind === 'request' && (
              <div className="items">
                {items.map((it, i) => (
                  <div className="item" key={i}>
                    <span className="num">{i + 1}</span>
                    <input value={it} onChange={e => setItems(xs => xs.map((x, j) => (j === i ? e.target.value : x)))} placeholder="e.g. Bank statement"
                      onFocus={track(v => setItems(xs => xs.map((x, j) => (j === i ? v : x))))}
                      onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); setItems(xs => [...xs.slice(0, i + 1), '', ...xs.slice(i + 1)]); setTimeout(() => (document.querySelectorAll('.cmpx .item input')[i + 1] as HTMLInputElement)?.focus(), 0); } }}
                      aria-label={`Document ${i + 1}`} />
                    <button type="button" className="ib" aria-label={`Remove document ${i + 1}`} onClick={() => setItems(xs => (xs.length > 1 ? xs.filter((_, j) => j !== i) : ['']))}>×</button>
                  </div>
                ))}
                <button type="button" className="lk add" onClick={() => setItems(xs => [...xs, ''])}>+ Add a document</button>
              </div>
            )}
          </section>

          {/* 3. Due (requests) */}
          {kind === 'request' && (
            <section className="step">
              <h3>{n(3)}When do you need them?</h3>
              {isSeries ? (
                <div className="chips">
                  {[3, 5, 7, 10, 15].map(d => <button type="button" key={d} className={'pill' + (dueDays === d ? ' on' : '')} onClick={() => setDueDays(d)}>{d} days after it's sent</button>)}
                </div>
              ) : (
                <div className="chips">
                  {DUE_QUICK.map(([d, label]) => {
                    const v = addDays(localDate(sendAt || now), d);
                    return <button type="button" key={d} className={'pill' + (!pickDue && due === v ? ' on' : '')} onClick={() => { setDue(v); setPickDue(false); }}>{label}<small>{prettyDate(v)}</small></button>;
                  })}
                  <button type="button" className={'pill' + (pickDue ? ' on' : '')} onClick={() => setPickDue(true)}>Pick a date</button>
                  {pickDue && <input type="date" value={due} min={localDate(sendAt || now)} onChange={e => setDue(e.target.value)} aria-label="Due date" className="due-pick" />}
                </div>
              )}
            </section>
          )}

          {/* 4. Message */}
          <section className="step">
            <h3>{n(kind === 'request' ? 4 : 3)}Message</h3>
            <input className="subj" value={subject} onChange={e => setSubject(e.target.value)} onFocus={track(setSubject)} maxLength={250} placeholder="Subject" aria-label="Subject" />
            <textarea className="msg" value={body} onChange={e => setBody(e.target.value)} onFocus={track(setBody)} rows={kind === 'request' ? 4 : 8} placeholder={kind === 'request' ? 'A short note to the client' : 'Write your email'} aria-label="Message" />
            <div className="inserts" role="group" aria-label="Insert automatically filled details">
              <span className="hint">Insert:</span>
              {INSERTS.filter(([t]) => kind === 'request' || t !== '{due_date}').map(([t, label]) => (
                <button type="button" key={t} className="pill tiny" onMouseDown={e => e.preventDefault()} onClick={() => insert(t)} title={`Adds ${t}, filled in for each client`}>+ {label}</button>
              ))}
            </div>
            {usesTokens && !isGroup && <p className="hint">The client sees: <b>{finalSubject || '…'}</b></p>}
            {kind === 'request' && <p className="hint">The list of documents and the due date are added below your note automatically.</p>}
          </section>

          {/* Reminders (requests) */}
          {kind === 'request' && (
            <section className="step rem">
              <div className="rem-sum">
                <Ic k="bell" />
                <p>{reminderSummary({ mode, every, max: maxR, stopOnReply, hasDue: isSeries || !!due, followName })}</p>
                <button type="button" className="lk" onClick={() => setShowRem(v => !v)} aria-expanded={showRem}>{showRem ? 'Done' : 'Change'}</button>
              </div>
              {showRem && (
                <div className="rem-adv">
                  <label>How often
                    <select value={mode} onChange={e => setMode(e.target.value as any)}>
                      <option value="gentle">Gentle (recommended)</option>
                      <option value="urgent">Every day</option>
                      <option value="custom">Every few days</option>
                      <option value="off">Don't remind</option>
                    </select>
                  </label>
                  {mode === 'custom' && <label>Every how many days<input type="number" min={1} max={30} value={every} onChange={e => setEvery(Number(e.target.value))} /></label>}
                  {mode !== 'off' && <label>At most<select value={maxR} onChange={e => setMaxR(Number(e.target.value))}>{[1, 2, 3, 4, 5, 6, 8, 10].map(k => <option key={k} value={k}>{k} reminder{k > 1 ? 's' : ''}</option>)}</select></label>}
                  <label>If there's no reply, give it to
                    <select value={followUp} onChange={e => setFollowUp(e.target.value)}>{people.map(p => <option key={p.id} value={p.id}>{p.id === me?.id ? `${p.full_name} (me)` : p.full_name}</option>)}</select>
                  </label>
                  {mode !== 'off' && <label className="wide">Reminder note (optional)<input value={note} onChange={e => setNote(e.target.value)} placeholder="Just a friendly reminder: we are still waiting for the following." /></label>}
                  <label className="chk wide"><input type="checkbox" checked={stopOnReply} onChange={e => setStopOnReply(e.target.checked)} />Stop reminding as soon as they reply</label>
                </div>
              )}
              <label className="chk repeat"><input type="checkbox" checked={repeat} onChange={e => setRepeat(e.target.checked)} /><span><b>Send this every month</b> (for example GST documents on the 1st)</span></label>
              {repeat && (
                <div className="rep">
                  <label>On day<select value={day} onChange={e => setDay(Number(e.target.value))}>{Array.from({ length: 28 }, (_, i) => i + 1).map(k => <option key={k} value={k}>{k}</option>)}</select></label>
                  <label>at<input type="time" value={time} onChange={e => setTime(e.target.value)} /></label>
                  <p className="hint">First one: {fmtAt(firstRun)} {TZ_LABEL}, then the same day every month.</p>
                  <label className="chk"><input type="checkbox" checked={firstNow} onChange={e => setFirstNow(e.target.checked)} />Also send the first one now</label>
                </div>
              )}
            </section>
          )}

          {/* When */}
          {!isSeries && (
            <section className="step whenstep">
              <div className="seg sm" role="radiogroup" aria-label="When to send">
                <button type="button" role="radio" aria-checked={when === 'now'} className={when === 'now' ? 'on' : ''} onClick={() => setWhen('now')}><Ic k="send" />Send now</button>
                <button type="button" role="radio" aria-checked={when === 'later'} className={when === 'later' ? 'on' : ''} onClick={() => setWhen('later')}><Ic k="clock" />Send later</button>
              </div>
              {when === 'later' && (
                <div className="later">
                  {presets.map(p => <button type="button" key={p.label} className={'pill' + (toLocalInput(p.at) === laterAt ? ' on' : '')} onClick={() => setLaterAt(toLocalInput(p.at))}>{p.label}<small>{fmtAt(p.at)}</small></button>)}
                  <label>Or pick a date and time<input type="datetime-local" value={laterAt} min={toLocalInput(new Date(Date.now() + 120000))} onChange={e => setLaterAt(e.target.value)} /></label>
                  <p className="hint">It goes out by itself within 5 minutes of this time ({TZ_LABEL}), even if nobody has Kaarbon open.</p>
                </div>
              )}
            </section>
          )}

          <section className="cmpx-preview">
            <button type="button" className="lk" onClick={() => setShowPreview(v => !v)} aria-expanded={showPreview}><Ic k={showPreview ? 'up' : 'down'} />{showPreview ? 'Hide preview' : 'Preview: see exactly what the client gets'}</button>
            {showPreview && (
              <div className="pv">
                {isGroup && <p className="hint">Example for one client in the group.</p>}
                <div className="pvh"><b>{finalSubject || '(no subject)'}</b><span>From {fromBox?.email} · To {isGroup ? 'each client in the group' : addrs.ok.join(', ') || '…'}</span></div>
                <pre>{finalBody || ' '}</pre>
              </div>
            )}
          </section>
        </div>

        {err && <p className="err" role="alert">{err}</p>}
        <div className="cmpx-foot">
          <button type="button" className="lk savetpl" onClick={saveTemplate} disabled={!subject.trim() && !body.trim()} title="Save this as a template the whole team can reuse"><Ic k="book" />Save as template</button>
          <span className={'hint' + (problems.length ? ' todo' : '')}>{problems[0] || (isSeries ? `Every month on day ${day} at ${time}.` : sendAt ? `Will send ${fmtAt(sendAt)}.` : 'Ready to send.')}</span>
          <button type="button" onClick={close}>Cancel</button>
          <button className="pri" disabled={!!problems.length || busy} type="submit">{sendLabel}</button>
        </div>
      </form>
    </div>
  );
}
