'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { sb } from '@/lib/supabase/client';
import { useApp } from '@/components/Shell';
import { Ic } from '@/components/icons';
import RequestCard, { STATUS, dueLine, reminderLine } from '@/components/RequestCard';
import { nextMonthlyRun, TZ_LABEL } from '@/lib/requests';

const TABS: [string, string, string[]][] = [
  ['waiting', 'Waiting on client', ['waiting']],
  ['replied', 'Client replied', ['replied']],
  ['no_response', 'No reply', ['no_response']],
  ['scheduled', 'Scheduled', ['scheduled']],
  ['failed', 'Problems', ['failed']],
  ['done', 'Done', ['complete', 'cancelled']],
  ['monthly', 'Monthly', []],
  ['templates', 'Templates', []]
];
const fmt = (iso?: string | null) => (iso ? new Date(iso).toLocaleString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' }) : '');

export default function Requests() {
  const sp = useSearchParams();
  const router = useRouter();
  const tab = sp.get('t') || 'waiting';
  const { toast, people, compose, refreshCounts, q } = useApp();
  const [reqs, setReqs] = useState<any[] | null>(null);
  const [items, setItems] = useState<Record<string, any[]>>({});
  const [series, setSeries] = useState<any[]>([]);
  const [failedMail, setFailedMail] = useState<any[]>([]);
  const [clientFilter, setClientFilter] = useState('');
  const [openId, setOpenId] = useState<string | null>(sp.get('id'));
  const [missing, setMissing] = useState(false);
  const [templates, setTemplates] = useState<any[]>([]);
  const timer = useRef<any>(null);

  const load = useCallback(async () => {
    sb().from('email_templates').select('*').order('kind').order('name').then(({ data, error }: any) => setTemplates(error ? [] : data || []));
    const [r, s, f] = await Promise.all([
      sb().from('client_requests').select('*, clients(name)').order('created_at', { ascending: false }).limit(1000),
      sb().from('request_series').select('*, clients(name), client_groups(name)').order('created_at', { ascending: false }),
      sb().from('messages').select('id, thread_id, to_emails, sent_at, last_error, request_id, threads(subject)').eq('status', 'failed').is('request_id', null).order('sent_at', { ascending: false }).limit(100)
    ]);
    if (r.error) { setMissing(/client_requests/.test(r.error.message)); setReqs([]); return; }
    setReqs(r.data || []); setSeries(s.data || []); setFailedMail(f.data || []);
    const ids = (r.data || []).map((x: any) => x.id);
    if (ids.length) {
      const { data: its } = await sb().from('client_request_items').select('*').in('request_id', ids.slice(0, 1000));
      const by: Record<string, any[]> = {};
      (its || []).forEach((i: any) => { (by[i.request_id] ||= []).push(i); });
      setItems(by);
    } else setItems({});
  }, []);

  useEffect(() => {
    load();
    const soon = () => { clearTimeout(timer.current); timer.current = setTimeout(load, 400); };
    const ch = sb().channel('requests-page')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'client_requests' }, soon)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'client_request_items' }, soon)
      .subscribe();
    const onFocus = () => load();
    window.addEventListener('focus', onFocus);
    return () => { sb().removeChannel(ch); clearTimeout(timer.current); window.removeEventListener('focus', onFocus); };
  }, [load]);

  const changed = useCallback(() => { load(); refreshCounts(); }, [load, refreshCounts]);
  const count = (k: string) => k === 'templates' ? templates.length : k === 'monthly' ? series.length : k === 'failed'
    ? (reqs || []).filter(r => r.status === 'failed').length + failedMail.length
    : (reqs || []).filter(r => TABS.find(t => t[0] === k)![2].includes(r.status)).length;

  const clientsInUse = useMemo(() => {
    const m = new Map<string, string>();
    (reqs || []).forEach(r => r.client_id && m.set(r.client_id, r.clients?.name || 'Client'));
    return Array.from(m.entries()).sort((a, b) => a[1].localeCompare(b[1]));
  }, [reqs]);
  const needle = q.trim().toLowerCase();
  const shown = (reqs || []).filter(r => TABS.find(t => t[0] === tab)?.[2].includes(r.status))
    .filter(r => !clientFilter || r.client_id === clientFilter)
    .filter(r => !needle || [r.subject, r.clients?.name, ...(r.to_emails || [])].join(' ').toLowerCase().includes(needle));
  const go = (k: string) => { setOpenId(null); router.push('/requests?t=' + k); };

  const mailAction = async (id: string, action: string, extra: any = {}) => {
    const r = await fetch(`/api/outbox/${id}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action, ...extra }) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) return toast(j.error || 'Could not do that.');
    toast(action === 'cancel' ? 'Email cancelled.' : 'Sent.'); changed();
  };

  const toggleSeries = async (s: any) => {
    const active = !s.active;
    const patch: any = { active };
    if (active) patch.next_run_at = nextMonthlyRun(s.day_of_month, s.send_time, new Date()).toISOString();
    const { error } = await sb().from('request_series').update(patch).eq('id', s.id);
    if (error) return toast('Could not save: ' + error.message);
    toast(active ? `Resumed. Next one goes out ${fmt(patch.next_run_at)}.` : 'Paused. No more monthly emails until you resume.');
    changed();
  };
  const deleteSeries = async (s: any) => {
    if (!confirm(`Delete the monthly request "${s.name}"? Requests already sent are kept.`)) return;
    const { error } = await sb().from('request_series').delete().eq('id', s.id);
    if (error) return toast('Could not delete: ' + error.message);
    toast('Monthly request deleted.'); changed();
  };

  const renameTemplate = async (t: any) => {
    const name = prompt('New name for this template:', t.name);
    if (!name?.trim() || name.trim() === t.name) return;
    const { error } = await sb().from('email_templates').update({ name: name.trim() }).eq('id', t.id);
    if (error) return toast(/duplicate|unique/i.test(error.message) ? 'A template with that name already exists.' : 'Could not rename: ' + error.message);
    toast('Template renamed.'); load();
  };
  const deleteTemplate = async (t: any) => {
    if (!confirm(`Delete the template "${t.name}"? Emails already sent are not affected.`)) return;
    const { error } = await sb().from('email_templates').delete().eq('id', t.id);
    if (error) return toast('Could not delete: ' + error.message);
    toast('Template deleted.'); load();
  };

  if (missing) return (
    <div className="empty-page"><h2>One more step</h2><p>Run the database update <code>20261218100000_scheduled_requests.sql</code> in Supabase → SQL Editor, then reload this page.</p></div>
  );

  return (
    <div className="rq">
      <div className="rq-head">
        <div>
          <h2>Document requests</h2>
          <p className="mu">Ask clients for documents. Kaarbon reminds them for you and stops when they reply.</p>
        </div>
        <div className="rq-btns">
          <button onClick={() => compose({ kind: 'request', repeat: true })}><Ic k="cal" />Monthly request</button>
          <button className="pri" onClick={() => compose({ kind: 'request' })}><Ic k="plus" />New request</button>
        </div>
      </div>

      <div className="rq-tabs" role="tablist">
        {TABS.map(([k, label]) => {
          const n = reqs ? count(k) : 0;
          return <button key={k} role="tab" aria-selected={tab === k} className={(tab === k ? 'on ' : '') + (k === 'failed' && n ? 'warn' : '')} onClick={() => go(k)}>{label}{n ? <span className="n">{n}</span> : null}</button>;
        })}
        <span className="sp" />
        {tab !== 'monthly' && clientsInUse.length > 1 && (
          <select value={clientFilter} onChange={e => setClientFilter(e.target.value)} aria-label="Filter by client">
            <option value="">All clients</option>
            {clientsInUse.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </select>
        )}
      </div>

      {tab === 'replied' && count('replied') > 0 && <p className="tipbar">These clients answered. Open each one, look at what they sent, and tick the documents that arrived.</p>}
      {tab === 'no_response' && count('no_response') > 0 && <p className="tipbar warn">These clients did not answer any reminder. Call them, or click <b>Send reminder now</b> to try again.</p>}
      {tab === 'templates' ? (
        <div className="rq-list">
          <p className="mu" style={{ margin: '0 0 6px' }}>Templates your team saved with <b>Save as template</b> in the New email / Request documents window. Everyone can use them.</p>
          {!templates.length && <div className="rq-empty"><p><b>No saved templates yet.</b></p><p className="mu">Write a request the way you like it, then click <b>Save as template</b> at the bottom of the window.</p></div>}
          {templates.map(t => (
            <div key={t.id} className="rq-series">
              <div className="rq-series-main">
                <b>{t.name} <span className={'st ' + (t.kind === 'request' ? 'st-sched' : 'st-off')}>{t.kind === 'request' ? 'Request' : 'Email'}</span></b>
                <span className="mu sm">{t.subject || '(no subject)'}{t.items?.length ? ` · ${t.items.length} document${t.items.length > 1 ? 's' : ''}: ${t.items.slice(0, 3).join(', ')}${t.items.length > 3 ? '…' : ''}` : ''}</span>
              </div>
              <div className="rq-series-act">
                <button onClick={() => compose({ kind: t.kind })}>Use</button>
                <button onClick={() => renameTemplate(t)}>Rename</button>
                <button className="danger" onClick={() => deleteTemplate(t)}>Delete</button>
              </div>
            </div>
          ))}
        </div>
      ) : reqs === null ? <div className="rq-list">{[0, 1, 2].map(i => <div key={i} className="sk sk-block" style={{ height: 64, marginBottom: 10 }} />)}</div>
        : tab === 'monthly' ? (
          <div className="rq-list">
            {!series.length && <div className="rq-empty"><p><b>No monthly requests yet.</b></p><p className="mu">Send the same request every month, for example GST documents on the 1st, to one client or a whole client group.</p><button className="pri" onClick={() => compose({ kind: 'request', repeat: true })}>Create a monthly request</button></div>}
            {series.map(s => (
              <div key={s.id} className={'rq-series' + (s.active ? '' : ' paused')}>
                <div className="rq-series-main">
                  <b>{s.name}</b>
                  <span className="mu sm">To {s.group_id ? `everyone in ${s.client_groups?.name || 'a group'}` : s.clients?.name || 'a client'} · day {s.day_of_month} of every month at {s.send_time} {TZ_LABEL} · {s.items?.length || 0} item{s.items?.length === 1 ? '' : 's'}</span>
                  <span className="sm">{s.active ? <>Next: <b>{fmt(s.next_run_at)}</b></> : <b>Paused</b>}</span>
                  {s.last_result && <span className="mu sm">Last run {s.last_result}</span>}
                </div>
                <div className="rq-series-act">
                  <Link className="btn" href={'/requests?t=waiting'} onClick={() => setClientFilter('')}>See sent requests</Link>
                  <button onClick={() => toggleSeries(s)}>{s.active ? 'Pause' : 'Resume'}</button>
                  <button className="danger" onClick={() => deleteSeries(s)}>Delete</button>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="rq-list">
            {tab === 'failed' && failedMail.map(m => (
              <div key={m.id} className="rq-row st-fail open">
                <div className="rq-sum">
                  <span className="st st-fail">Email not sent</span>
                  <b className="rq-subj">{m.threads?.subject || '(no subject)'}</b>
                  <span className="mu sm">To {(m.to_emails || []).join(', ')}</span>
                </div>
                <p className="err sm" style={{ margin: '6px 0' }}>{m.last_error || 'Could not send.'}</p>
                <div className="rqc-act">
                  <Link className="btn" href={`/triage?f=scheduled&id=${m.thread_id}`}>Open email</Link>
                  <button className="pri" onClick={() => mailAction(m.id, 'retry', /stopped while sending/i.test(m.last_error || '') ? { confirm: confirm('Kaarbon may have sent this already. Check Sent in Gmail first. Send it again?') } : {})}>Try again</button>
                  <button className="danger" onClick={() => confirm('Cancel this email? It will not be sent.') && mailAction(m.id, 'cancel')}>Cancel email</button>
                </div>
              </div>
            ))}
            {!shown.length && !(tab === 'failed' && failedMail.length) && (
              <div className="rq-empty">
                {tab === 'waiting' ? (
                  <>
                    <p><b>Nothing is waiting on clients.</b></p>
                    <ol className="how">
                      <li><span>1</span><b>Ask</b>Pick the client and tick the documents you need.</li>
                      <li><span>2</span><b>Kaarbon chases</b>It emails them and sends polite reminders.</li>
                      <li><span>3</span><b>Tick what arrives</b>When they reply, tick the documents. Done.</li>
                    </ol>
                    <button className="pri" onClick={() => compose({ kind: 'request' })}>Ask a client for documents</button>
                  </>
                )
                  : tab === 'failed' ? <p><b>No problems.</b> Every email and reminder went out.</p>
                  : <p className="mu">Nothing here{clientFilter ? ' for this client' : ''}.</p>}
              </div>
            )}
            {shown.map(r => {
              const its = items[r.id] || [];
              const got = its.filter(i => i.done).length;
              const isOpen = openId === r.id;
              const [label, cls] = STATUS[r.status] || [r.status, ''];
              return (
                <div key={r.id} className={'rq-row ' + cls + (isOpen ? ' open' : '')}>
                  <button className="rq-sum" onClick={() => setOpenId(isOpen ? null : r.id)} aria-expanded={isOpen}>
                    <span className={'st ' + cls}>{label}</span>
                    <b className="rq-subj">{r.subject}</b>
                    <span className="rq-cl">{r.clients?.name || r.to_emails?.[0]}</span>
                    <span className="rq-got">{got}/{its.length}</span>
                    <span className={'rq-due sm' + (/Overdue/.test(dueLine(r)) ? ' late' : ' mu')}>{dueLine(r)}</span>
                    <span className="rq-rem sm mu">{reminderLine(r)}</span>
                    <Ic k={isOpen ? 'up' : 'down'} />
                  </button>
                  {isOpen && <RequestCard req={r} items={its} onChanged={changed} toast={toast} people={people} />}
                </div>
              );
            })}
          </div>
        )}
    </div>
  );
}
