'use client';
import { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { sb } from '@/lib/supabase/client';
import { STATUSES } from '@/lib/templates';
import { useApp } from '@/components/Shell';
import { Av, Ic } from '@/components/icons';
import CreateWork from '@/components/CreateWork';

const fd = (s?: string) => (s ? new Date(s + 'T00:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) : 'No date');
const days = (s?: string) => (s ? Math.round((new Date(s + 'T00:00').getTime() - new Date(new Date().toDateString()).getTime()) / 864e5) : 99);
const addMonths = (s: string, m: number) => { const d = new Date(s + 'T00:00'); d.setMonth(d.getMonth() + m); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };

function Work() {
  const { people, toast, q, me } = useApp();
  const wsp = useSearchParams();
  const router = useRouter();
  const clientId = wsp.get('client');
  const openId = wsp.get('open');
  const wantNew = wsp.get('new');
  const [items, setItems] = useState<any[]>([]);
  const [clients, setClients] = useState<any[]>([]);
  const [client, setClient] = useState<{id:string;name:string}|null>(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const [clientError,setClientError]=useState('');
  const detailRequest=useRef(0);
  const request = useRef(0);
  const [who, setWho] = useState('all');
  const [open, setOpen] = useState<string | null>(openId);
  const [tasks, setTasks] = useState<any[]>([]);
  const [mails, setMails] = useState<any[]>([]);
  const [mk, setMk] = useState(false);
  useEffect(() => { setWho('all'); }, [clientId]);
  useEffect(() => { setOpen(openId); setMk(Boolean(wantNew)); }, [clientId, openId, wantNew]);
  const closeDetail=()=>{setOpen(null);if(openId){const p=new URLSearchParams(wsp.toString());p.delete('open');router.replace('/work'+(p.size?'?'+p.toString():''));}};
  const closeCreate=()=>{setMk(false);if(wantNew){const p=new URLSearchParams(wsp.toString());p.delete('new');router.replace('/work'+(p.size?'?'+p.toString():''));}};
  const [newTask, setNewTask] = useState('');

  const load = useCallback(async () => {
    const token=++request.current;
    let query=sb().from('work_items').select('*, clients(name), work_tasks(done)').order('due_date',{nullsFirst:false}).order('id');
    if(clientId)query=query.eq('client_id',clientId);
    const rows:any[]=[];
    let err='';
    for(let from=0;;from+=500){
      const {data,error}=await query.range(from,from+499);
      if(token!==request.current)return;
      if(error){err=error.message||'Could not load work.';break}
      rows.push(...(data||[]));
      if((data||[]).length<500)break;
    }
    if(token!==request.current)return;
    setItems(rows);setError(err);setBusy(false);
  },[clientId]);
  useEffect(()=>{setItems([]);setBusy(true);setError('');load();return()=>{request.current++}},[load]);
  useEffect(()=>{let alive=true;sb().from('clients').select('id,name').order('name').then(({data}:any)=>{if(alive)setClients(data||[])});return()=>{alive=false}},[]);
  useEffect(()=>{let alive=true;setClient(null);setClientError('');if(clientId)sb().from('clients').select('id,name').eq('id',clientId).maybeSingle().then(({data,error}:any)=>{if(alive){setClient(data||null);if(error||!data)setClientError(error?.message||'Client not found.')}});return()=>{alive=false}},[clientId]);
  const loadTasks = useCallback(async (id: string) => {
    const token=++detailRequest.current;
    const [t, m] = await Promise.all([
      sb().from('work_tasks').select('*').eq('work_id', id).order('position'),
      sb().from('threads').select('id,subject,last_message_at,folder').eq('work_id', id)
    ]);
    if(token===detailRequest.current){setTasks(t.data || []); setMails(m.data || []);}
  }, []);
  useEffect(() => { setTasks([]);setMails([]);if (open) loadTasks(open);return()=>{detailRequest.current++}; }, [open, loadTasks]);

  const w = items.find(x => x.id === open && (!clientId || x.client_id===clientId));
  const setStatus = async (item: any, s: string) => {
    await sb().from('work_items').update({ status: s }).eq('id', item.id);
    if (s === 'done') {
      await sb().from('work_tasks').update({ done: true }).eq('work_id', item.id);
      const m = ({ Monthly: 1, Quarterly: 3, Yearly: 12 } as any)[item.recurrence];
      if (m && item.due_date) {
        const { data: nx } = await sb().from('work_items').insert({ title: item.title, client_id: item.client_id, template: item.template, assignee: item.assignee, due_date: addMonths(item.due_date, m), recurrence: item.recurrence, created_by: me.id }).select().single();
        const { data: ts } = await sb().from('work_tasks').select('title,position').eq('work_id', item.id);
        if (nx && ts?.length) await sb().from('work_tasks').insert(ts.map((t: any) => ({ ...t, work_id: nx.id })));
        toast(`Completed. Next ${item.recurrence.toLowerCase()} job due ${fd(nx?.due_date)}`);
      } else toast('Marked complete');
    } else toast('Moved to ' + STATUSES.find(x => x[0] === s)?.[1]);
    load(); if (open) loadTasks(open);
  };
  const toggle = async (t: any) => {
    await sb().from('work_tasks').update({ done: !t.done }).eq('id', t.id);
    const next = tasks.map(x => (x.id === t.id ? { ...x, done: !t.done } : x));
    setTasks(next);
    if (w) {
      if (w.status === 'planned' && next.some(x => x.done)) await sb().from('work_items').update({ status: 'progress' }).eq('id', w.id);
      if (next.length && next.every(x => x.done) && ['planned', 'progress'].includes(w.status)) { await sb().from('work_items').update({ status: 'review' }).eq('id', w.id); toast('Checklist complete, sent for review'); }
    }
    load();
  };

  const shown = items.filter(x => (!clientId || x.client_id === clientId) && (who === 'all' || (who==='unassigned'?!x.assignee:x.assignee === who)) && (!q || (x.title + ' ' + (x.clients?.name || '')).toLowerCase().includes(q.toLowerCase())));
  const pname = (id: string) => people.find(p => p.id === id)?.full_name || 'Unassigned';
  const ini = (id: string) => pname(id).split(' ').map((s: string) => s[0]).join('');

  return (
    <div className="work-page">
      {clientId&&<div className="client-work-header">
        <div className="client-work-title"><Link href="/work" className="client-work-back" aria-label="All work" title="All work">←</Link><Av name={client?.name||'Client'} square/><div><h2>{client?.name||'Client work'}</h2><p className="mu sm">{busy?'Loading work…':items.length+' work items · '+items.filter(x=>!x.assignee).length+' unassigned'}</p></div></div>
        <div className="client-work-nav" aria-label="Client navigation"><span aria-current="page">Work</span><Link href={'/contacts?c='+clientId}>Client details</Link><Link href={'/triage?f=inbox&cl='+clientId}>Triage</Link></div>
      </div>}
      {(error||clientError)&&<p className="err" role="alert">{error||clientError}</p>}
      <div className="top">
        <div><p className="mu">Drag cards between columns, or open one to update it.</p></div>
        <div className="btns" style={{ alignItems: 'end' }}>
          <label style={{ width: 200 }}>Assignee<select value={who} onChange={e => setWho(e.target.value)}><option value="all">Everyone</option><option value="unassigned">Unassigned</option>{people.map(p => <option key={p.id} value={p.id}>{p.full_name}</option>)}</select></label>
          <button className="pri" disabled={Boolean(clientId&&!client)} onClick={() => setMk(true)}>New work</button>
        </div>
      </div>
      <div className="work-board" aria-label="Work board">
        {STATUSES.map(([k, l]) => {
          const it = shown.filter(x => x.status === k);
          return (
            <section key={k} className="work-column" aria-labelledby={`work-column-${k}`} onDragOver={e => e.preventDefault()} onDrop={e => { const it2 = items.find(x => x.id === e.dataTransfer.getData('text/plain')); if (it2 && it2.status !== k) setStatus(it2, k); }}>
              <h3 id={`work-column-${k}`} className="work-column-heading"><span>{l}</span><span className="work-column-count">{it.length}</span></h3>
              <div className="work-column-list" tabIndex={0} role="region" aria-label={`${l} work items`}>
              {it.map(x => {
                const dn = (x.work_tasks || []).filter((t: any) => t.done).length, tot = (x.work_tasks || []).length;
                const d = days(x.due_date);
                return (
                  <article key={x.id} className="card" draggable onDragStart={e => e.dataTransfer.setData('text/plain', x.id)} onClick={() => setOpen(x.id)} tabIndex={0} role="button" onKeyDown={e => e.key === 'Enter' && setOpen(x.id)}>
                    <b>{x.title}</b><span className="mu sm">{x.clients?.name || 'No client'}</span>
                    <span className="pg"><i style={{ width: tot ? (dn / tot) * 100 + '%' : '0%' }} /></span>
                    <span className="meta"><span className={'due ' + (x.status !== 'done' && d < 0 ? 'od' : x.status !== 'done' && d <= 2 ? 'sn' : '')}>{fd(x.due_date)}</span><span>{dn}/{tot} tasks</span>{x.assignee && <span className="av" title={pname(x.assignee)}>{ini(x.assignee)}</span>}</span>
                  </article>
                );
              })}
              {!it.length && <p className="work-column-empty">{busy?"Loading…":"No work items"}</p>}
              </div>
            </section>
          );
        })}
      </div>

      {w && (
        <aside className="drawer">
          <div className="btns" style={{ justifyContent: 'space-between' }}><span className="tag">{w.recurrence !== 'None' ? 'Repeats ' + w.recurrence.toLowerCase() : 'One-off'}</span><button onClick={closeDetail}>Close</button></div>
          <h2 style={{ fontSize: 26, margin: '12px 0 4px' }}>{w.title}</h2>
          <p className="mu">{w.clients?.name || 'No client'}</p>
          <div className="g2" style={{ marginTop: 14 }}>
            <label>Status<select value={w.status} onChange={e => setStatus(w, e.target.value)}>{STATUSES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
            <label>Assignee<select value={w.assignee || ''} onChange={async e => { await sb().from('work_items').update({ assignee: e.target.value || null }).eq('id', w.id); load(); }}><option value="">Unassigned</option>{people.map(p => <option key={p.id} value={p.id}>{p.full_name}</option>)}</select></label>
            <label>Due date<input type="date" value={w.due_date || ''} onChange={async e => { await sb().from('work_items').update({ due_date: e.target.value || null }).eq('id', w.id); load(); }} /></label>
            <label>Repeats<select value={w.recurrence} onChange={async e => { await sb().from('work_items').update({ recurrence: e.target.value }).eq('id', w.id); load(); }}>{['None', 'Monthly', 'Quarterly', 'Yearly'].map(x => <option key={x}>{x}</option>)}</select></label>
          </div>
          <section className="blk"><h3>Checklist <span className="mu sm">{tasks.filter(t => t.done).length} of {tasks.length}</span></h3>
            {tasks.map(t => <label key={t.id} className={'chk ' + (t.done ? 'dn' : '')}><input type="checkbox" checked={t.done} onChange={() => toggle(t)} /><span>{t.title}</span></label>)}
            <form className="row" onSubmit={async e => { e.preventDefault(); if (!newTask.trim()) return; await sb().from('work_tasks').insert({ work_id: w.id, title: newTask.trim(), position: tasks.length }); setNewTask(''); loadTasks(w.id); load(); }}>
              <input value={newTask} onChange={e => setNewTask(e.target.value)} placeholder="Add a task" aria-label="Add a task" /><button>Add</button>
            </form>
          </section>
          <section className="blk"><h3>Linked emails</h3>
            {mails.length ? mails.map(m => <p key={m.id} style={{ margin: '4px 0' }}><a href={`/triage?f=${m.folder}&id=${m.id}`}><Ic k="inbox" /> {m.subject}</a></p>) : <p className="mu sm">None yet. Use Create work on an email to link it.</p>}
          </section>
        </aside>
      )}
      {mk && <CreateWork clients={client&&!clients.some(c=>c.id===client.id)?[client,...clients]:clients} initialClient={clientId||undefined} onClose={closeCreate} onDone={id => { setMk(false); load(); setOpen(id); if(wantNew||openId){const p=new URLSearchParams(wsp.toString());p.delete('new');p.set('open',id);router.replace('/work?'+p.toString());} }} />}
    </div>
  );
}

export default function Page() {
  return <Suspense><Work /></Suspense>;
}
