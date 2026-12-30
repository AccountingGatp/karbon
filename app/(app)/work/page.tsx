'use client';
import { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { sb } from '@/lib/supabase/client';
import { STATUSES } from '@/lib/templates';
import { useApp } from '@/components/Shell';
import { Av, Ic } from '@/components/icons';
import CreateWork from '@/components/CreateWork';
import { visibleMasterWork } from '@/lib/workflow-master';
import { groupProjects, readSop, writeSop, parseLegacySop, safeSopUrl, taskCompletionStatus, type SopLink, type Project } from '@/lib/work-projects';

const fd = (s?: string) => (s ? new Date(s + 'T00:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) : 'No date');
const days = (s?: string) => (s ? Math.round((new Date(s + 'T00:00').getTime() - new Date(new Date().toDateString()).getTime()) / 864e5) : 99);
const addMonths = (s: string, m: number) => { const d = new Date(s + 'T00:00'); d.setMonth(d.getMonth() + m); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };

function SopEditor({ value, save }: { value: string; save: (value: string) => Promise<boolean> }) {
  const [editing, setEditing] = useState(false);
  const [links, setLinks] = useState<SopLink[]>([]);
  const [notes, setNotes] = useState('');
  const [bulk, setBulk] = useState('');
  const [bulkOpen, setBulkOpen] = useState(false);
  const [message, setMessage] = useState('');
  const [saving, setSaving] = useState(false);
  const saved = readSop(value || '');
  const start = (add = false) => {
    setLinks(add ? [...saved.links, {title:'',url:''}] : saved.links);
    setNotes(saved.notes); setBulk(''); setBulkOpen(false); setMessage(''); setEditing(true);
  };
  const update = (i: number, patch: Partial<SopLink>) => setLinks(old => old.map((s,n)=>n===i?{...s,...patch}:s));
  const importLinks = () => {
    const parsed = parseLegacySop(bulk);
    if (!parsed.links.length) { setMessage('Paste at least one valid HTTP or HTTPS link.'); return; }
    const existing = new Set(links.map(s=>safeSopUrl(s.url)||s.url.trim()));
    const added = parsed.links.filter(s=>{if(existing.has(s.url))return false;existing.add(s.url);return true;});
    setLinks(old=>[...old.filter(s=>s.title.trim()||s.url.trim()),...added]);
    if (parsed.notes) setNotes(old=>[old,parsed.notes].filter(Boolean).join('\n\n'));
    setBulk(''); setBulkOpen(false); setMessage(added.length ? added.length+' SOP link(s) added. Save SOPs to keep them.' : 'These links are already in the list.');
  };
  return <div className="task-sop">
    {!editing ? <>
      <div className="sop-head"><span className="sop-heading">SOPs{saved.links.length ? ' ('+saved.links.length+')' : ''}</span><div className="btns">
        {!!value && <button type="button" onClick={()=>start()}>Edit SOPs</button>}
        <button type="button" onClick={()=>start(true)}>+ Add SOP</button>
      </div></div>
      {saved.links.length>0 && <ul className="sop-list">{saved.links.map((s,i)=><li key={i}>
        <span className="sop-doc-icon" aria-hidden="true">↗</span><a href={s.url} target="_blank" rel="noopener noreferrer" className="sop-link" title={s.url}><strong>{s.title}</strong><span>Open SOP ↗</span></a>
      </li>)}</ul>}
      {saved.notes && <p className="task-sop-copy">{saved.notes}</p>}
    </> : <form className="sop-form" onSubmit={async e=>{
      e.preventDefault(); setMessage('');
      if (bulk.trim()) {setMessage('Import the pasted links before saving.');setBulkOpen(true);return;}
      let next: string;
      try { next=writeSop({links:links.filter(s=>s.title.trim()||s.url.trim()),notes}); }
      catch(e) { setMessage(e instanceof Error?e.message:'Enter a valid link.'); return; }
      setSaving(true);
      try { if(await save(next))setEditing(false); else setMessage('Could not save. Your edits are still here.'); }
      catch { setMessage('Could not save. Please try again.'); }
      finally { setSaving(false); }
    }}>
      <div className="sop-head"><span className="sop-heading">Manage SOPs</span><button type="button" disabled={saving} onClick={()=>setBulkOpen(v=>!v)}>{bulkOpen?'Hide bulk paste':'Paste multiple links'}</button></div>
      {bulkOpen && <div className="sop-bulk">
        <label>Paste links with optional names<textarea rows={4} value={bulk} onChange={e=>setBulk(e.target.value)} placeholder={'MSO Fee - https://…\nReimbursement - https://…'} disabled={saving}/></label>
        <div className="btns"><button type="button" disabled={saving||!bulk.trim()} onClick={importLinks}>Import links</button><button type="button" disabled={saving} onClick={()=>{setBulk('');setBulkOpen(false);setMessage('');}}>Clear paste</button></div>
      </div>}
      {links.map((s,i)=><div key={i} className="sop-edit-row">
        <div className="sop-head"><strong>SOP {i+1}</strong><button type="button" disabled={saving} aria-label={'Remove SOP '+(i+1)} onClick={()=>setLinks(old=>old.filter((_,n)=>n!==i))}>Remove</button></div>
        <label>SOP name<input value={s.title} onChange={e=>update(i,{title:e.target.value})} placeholder="e.g. MSO Fee" disabled={saving}/></label>
        <label>Document link<input type="text" inputMode="url" value={s.url} onChange={e=>update(i,{url:e.target.value})} placeholder="https://docs.google.com/…" disabled={saving}/></label>
      </div>)}
      <button type="button" className="sop-add-row" disabled={saving} onClick={()=>setLinks(old=>[...old,{title:'',url:''}])}>+ Add another SOP</button>
      <label>Additional instructions (optional)<textarea rows={3} value={notes} onChange={e=>setNotes(e.target.value)} placeholder="Notes or procedure instructions" disabled={saving}/></label>
      {message && <p className="sop-message" role="status">{message}</p>}
      <div className="btns sop-actions"><button type="button" disabled={saving} onClick={()=>setEditing(false)}>Cancel</button><button className="pri" disabled={saving}>{saving?'Saving…':'Save SOPs'}</button></div>
    </form>}
  </div>;
}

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
  const [view, setView] = useState<'projects' | 'tasks'>('projects');
  const [projectId, setProjectId] = useState<string | null>(null);
  const [moving, setMoving] = useState(false);
  const movingRef = useRef(false);
  const completionPending = useRef(new Set<string>());
  const [completing, setCompleting] = useState<Set<string>>(() => new Set());
  const [createClient, setCreateClient] = useState<string | undefined>(undefined);
  const [open, setOpen] = useState<string | null>(openId);
  const [tasks, setTasks] = useState<any[]>([]);
  const [mails, setMails] = useState<any[]>([]);
  const [mk, setMk] = useState(false);
  useEffect(() => { setWho('all'); }, [clientId]);
  useEffect(() => { setOpen(openId); setProjectId(null); setCreateClient(undefined); setMk(Boolean(wantNew)); }, [clientId, openId, wantNew]);
  const closeDetail=()=>{setOpen(null);if(openId){const p=new URLSearchParams(wsp.toString());p.delete('open');router.replace('/work'+(p.size?'?'+p.toString():''));}};
  const closeCreate=()=>{setMk(false);setCreateClient(undefined);if(wantNew){const p=new URLSearchParams(wsp.toString());p.delete('new');router.replace('/work'+(p.size?'?'+p.toString():''));}};
  const [syncing,setSyncing]=useState(false);
  const admin=['admin','partner'].includes(me?.role);
  const [newTask, setNewTask] = useState('');

  const load = useCallback(async () => {
    const token=++request.current;
    let query=sb().from('work_items').select('*, clients(name, project_status, workflow_project_id, workflow_project_name, work_project_hidden), work_tasks(done)').order('due_date',{nullsFirst:false}).order('id');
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
    if(!err)setItems(rows.filter(visibleMasterWork));setError(err);setBusy(false);
  },[clientId]);
  useEffect(()=>{setItems([]);setBusy(true);setError('');load();return()=>{request.current++}},[load]);
  useEffect(()=>{const interval=setInterval(()=>void load(),60000);return()=>clearInterval(interval)},[load]);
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
    if (item.status === s) return;
    const {error} = await sb().from('work_items').update({ status: s }).eq('id', item.id).select('id').single();
    if(error) return toast('Could not move task: ' + error.message);
    if (s === 'done') {
      await sb().from('work_tasks').update({ done: true }).eq('work_id', item.id);
      const m = item.workflow_master_id ? 0 : ({ Monthly: 1, Quarterly: 3, Yearly: 12 } as any)[item.recurrence];
      if (m && item.due_date) {
        const { data: nx } = await sb().from('work_items').insert({ title: item.title, client_id: item.client_id, template: item.template, assignee: item.assignee, due_date: addMonths(item.due_date, m), recurrence: item.recurrence, sop: item.sop || '', created_by: me.id }).select().single();
        const { data: ts } = await sb().from('work_tasks').select('title,position,sop').eq('work_id', item.id);
        if (nx && ts?.length) await sb().from('work_tasks').insert(ts.map((t: any) => ({ ...t, work_id: nx.id })));
        toast(`Completed. Next ${item.recurrence.toLowerCase()} job due ${fd(nx?.due_date)}`);
      } else toast('Marked complete');
    } else toast('Moved to ' + STATUSES.find(x => x[0] === s)?.[1]);
    load(); if (open) loadTasks(open);
  };
  // The project checklist is a direct status toggle; unlike completing a job
  // through its detail workflow it never creates a new recurring work item or
  // changes the existing nested checklist/SOPs.
  const toggleProjectTask = async (item: any, checked: boolean) => {
    const status = taskCompletionStatus(item.status, checked);
    if (status === item.status || completionPending.current.has(item.id)) return;
    completionPending.current.add(item.id);
    setCompleting(new Set(completionPending.current));
    try {
      const {data,error} = await sb().from('work_items').update({status})
        .eq('id',item.id).eq('status',item.status).select('id,status').single();
      if (error || !data) {
        toast('Could not update task. Refresh and try again.');
        await load(); return;
      }
      setItems(prev=>prev.map(x=>x.id===data.id?{...x,status:data.status}:x));
      toast(checked?'Task marked complete':'Task reopened');
      await load();
    } catch {
      toast('Could not update task. Please try again.');
    } finally {
      completionPending.current.delete(item.id);
      setCompleting(new Set(completionPending.current));
    }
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

  const shown = items.filter(x => (!clientId || x.client_id === clientId) && (who === 'all' || (who==='unassigned'?!x.assignee:x.assignee === who)) && (!q || (x.title + ' ' + (x.clients?.workflow_project_name || x.clients?.name || '')).toLowerCase().includes(q.toLowerCase())));
  const projects = groupProjects(items);
  const visibleIds = new Set(shown.map(x => x.id));
  const shownProjects = projects.filter(project => project.items.some(x => visibleIds.has(x.id)));
  const project = projects.find(x => x.clientId === projectId);
  const syncMaster=async()=>{setSyncing(true);try {const res=await fetch('/api/workflow-master',{method:'POST'});const data=await res.json();if(!res.ok)throw new Error(data.error);toast('Workflow synced: '+data.projects+' projects, '+data.tasks+' tasks');await load();}catch(e){toast(e instanceof Error?e.message:'Could not sync Workflow');}finally{setSyncing(false);}};
  const removeProject=async(p: Project<any>)=>{if(!window.confirm('Remove '+p.title+' from the Work board? Its contacts, tasks, SOPs and emails will be preserved.'))return;try{const res=await fetch('/api/workflow-master/project?id='+encodeURIComponent(p.clientId),{method:'DELETE'});if(!res.ok)throw new Error('Could not remove project');setProjectId(null);setOpen(null);await load();toast('Project removed from Work board');}catch(e){toast('Could not remove project');}};
  const setProjectStatus = async (p: Project<any>, status: string) => {
    if (movingRef.current || status === p.status) return;
    movingRef.current = true; setMoving(true);
    try {
      const {error} = await sb().from('clients').update({project_status:status}).eq('id',p.clientId).select('id').single();
      if (error) return toast('Could not move project: ' + error.message);
      setItems(prev => prev.map(x=>x.client_id===p.clientId ? {...x, clients:{...x.clients, project_status:status}} : x));
      toast(p.title + ' moved to ' + STATUSES.find(x=>x[0]===status)?.[1]);
      await load();
    } finally { movingRef.current = false; setMoving(false); }
  };
  const saveSop = async (table: 'work_items' | 'work_tasks', id: string, value: string) => {
    const {error} = await sb().from(table).update({sop:value}).eq('id',id).select('id').single();
    if(error) { toast('Could not save SOP: ' + error.message); return false; }
    if(table==='work_items') setItems(prev=>prev.map(x=>x.id===id?{...x,sop:value}:x));
    else setTasks(prev=>prev.map(x=>x.id===id?{...x,sop:value}:x));
    toast('SOP saved');
    return true;
  };
  const pname = (id: string) => people.find(p => p.id === id)?.full_name || 'Unassigned';
  const ini = (id: string) => pname(id).split(' ').map((s: string) => s[0]).join('');

  return (
    <div className="work-page">
      {clientId&&<div className="client-work-header">
        <div className="client-work-title"><Link href="/work" className="client-work-back" aria-label="All work" title="All work">←</Link><Av name={client?.name||'Client'} square/><div><h2>{client?.name||'Client work'}</h2><p className="mu sm">{busy?'Loading work…':items.length+' tasks · '+items.filter(x=>!x.assignee).length+' unassigned'}</p></div></div>
        <div className="client-work-nav" aria-label="Client navigation"><span aria-current="page">Work</span><Link href={'/contacts?c='+clientId}>Client details</Link><Link href={'/triage?f=inbox&cl='+clientId}>Triage</Link></div>
      </div>}
      {(error||clientError)&&<p className="err" role="alert">{error||clientError}</p>}
      <div className="work-responsive">
      <div className="top work-toolbar">
        <div className="work-view-toggle" role="group" aria-label="Work view">
          <button className={view==='projects'?'pri':''} aria-pressed={view==='projects'} onClick={()=>setView('projects')}>Projects</button>
          <button className={view==='tasks'?'pri':''} aria-pressed={view==='tasks'} onClick={()=>setView('tasks')}>Tasks</button>
        </div>
        <div className="btns work-toolbar-actions">
          <label className="work-assignee-filter">Assignee<select value={who} onChange={e => setWho(e.target.value)}><option value="all">Everyone</option><option value="unassigned">Unassigned</option>{people.map(p => <option key={p.id} value={p.id}>{p.full_name}</option>)}</select></label>
          {admin&&<button disabled={syncing} onClick={()=>void syncMaster()}>{syncing?"Syncing…":"Sync Workflow"}</button>}
          <button className="pri" disabled={Boolean(clientId&&!client)} onClick={() => {setCreateClient(undefined);setMk(true);}}>New work</button>
        </div>
      </div>
      <div className={'work-layout'+(project||w?' detail-open':'')}>
      <div className="work-board" aria-label="Work board">
        {STATUSES.map(([k, l]) => {
          const it = shown.filter(x => x.status === k && (view==='tasks' || !x.client_id));
          const grouped = view==='projects' ? shownProjects.filter(x=>x.status===k) : [];
          return (
            <section key={k} className="work-column" aria-labelledby={`work-column-${k}`} onDragOver={e => e.preventDefault()} onDrop={e => { e.preventDefault(); const id=e.dataTransfer.getData('text/plain'); const p=projects.find(x=>x.key===id); if(p && view==='projects') { void setProjectStatus(p,k); return; } const it2=items.find(x=>x.id===id); if(it2 && it2.status!==k && (view==='tasks'||!it2.client_id)) void setStatus(it2,k); }}>
              <h3 id={`work-column-${k}`} className="work-column-heading"><span>{l}</span><span className="work-column-count">{it.length + grouped.length}</span></h3>
              <div className="work-column-list" tabIndex={0} role="region" aria-label={`${l} work items`}>
              {grouped.map(p=>{
                const completed=p.items.filter(x=>x.status==='done').length;
                const waiting=p.items.filter(x=>x.status==='waiting').length;
                return <article key={p.key} className={'card project-card'+(p.clientId===projectId?' selected':'')} aria-pressed={p.clientId===projectId} draggable={!moving} onDragStart={e=>{e.dataTransfer.effectAllowed='move';e.dataTransfer.setData('text/plain',p.key);}} onClick={()=>{setOpen(null);setProjectId(p.clientId);}} tabIndex={0} role="button" onKeyDown={e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();setOpen(null);setProjectId(p.clientId);}}}>
                  <div className="project-card-title"><Av name={p.title} square/><b>{p.title}</b></div>
                  <span className="mu sm">{p.items.length} tasks{waiting ? ' · '+waiting+' waiting' : ''}</span>
                  <span className="pg"><i style={{width:completed/p.items.length*100+'%'}}/></span>
                  <span className="meta"><span>{completed}/{p.items.length} completed</span><span className="project-open">Open project ›</span></span>
                </article>;
              })}
              {it.map(x => {
                const dn = (x.work_tasks || []).filter((t: any) => t.done).length, tot = (x.work_tasks || []).length;
                const d = days(x.due_date);
                return (
                  <article key={x.id} className={'card'+(x.id===open?' selected':'')} aria-pressed={x.id===open} draggable onDragStart={e => e.dataTransfer.setData('text/plain', x.id)} onClick={() => {setProjectId(null);setOpen(x.id);}} tabIndex={0} role="button" onKeyDown={e => {if(e.key==='Enter'||e.key===' '){e.preventDefault();setProjectId(null);setOpen(x.id);}}}>
                    <b>{x.title}</b><span className="mu sm">{x.clients?.name || 'No client'}</span>
                    <span className="pg"><i style={{ width: tot ? (dn / tot) * 100 + '%' : '0%' }} /></span>
                    <span className="meta"><span className={'due ' + (x.status !== 'done' && d < 0 ? 'od' : x.status !== 'done' && d <= 2 ? 'sn' : '')}>{fd(x.due_date)}</span><span>{dn}/{tot} tasks</span>{x.assignee && <span className="av" title={pname(x.assignee)}>{ini(x.assignee)}</span>}</span>
                  </article>
                );
              })}
              {!it.length && !grouped.length && <p className="work-column-empty">{busy?"Loading…":"No work items"}</p>}
              </div>
            </section>
          );
        })}
      </div>

      {project && !w && <aside key={'project:'+project.clientId} className="work-detail project-detail" aria-labelledby="work-detail-title">
        <div className="work-detail-header">
          <div className="work-detail-heading"><div className="work-detail-identity"><Av name={project.title} square/><div><h2 id="work-detail-title">{project.title}</h2><p className="mu sm">{project.items.filter(x=>x.status==='done').length} of {project.items.length} tasks completed</p></div></div><button className="work-detail-close" onClick={()=>setProjectId(null)} aria-label="Close project">Close</button></div>
          <div className="work-detail-progress" role="progressbar" aria-label="Project progress" aria-valuemin={0} aria-valuemax={project.items.length} aria-valuenow={project.items.filter(x=>x.status==='done').length}><i style={{width:project.items.filter(x=>x.status==='done').length/project.items.length*100+'%'}}/></div>
          {admin&&<div className="work-detail-actions"><button className="work-delete" onClick={()=>void removeProject(project)}>Delete project</button></div>}
        </div>
        <div className="work-detail-body">
        <label style={{marginTop:16}}>Project status<select value={project.status} disabled={moving} onChange={e=>void setProjectStatus(project,e.target.value)}>{STATUSES.map(([k,l])=><option key={k} value={k}>{l}</option>)}</select></label>
        <p className="mu sm">Moving the project keeps individual task statuses and progress unchanged.</p>
        <section className="blk project-task-list">
          <div className="btns" style={{justifyContent:'space-between'}}><h3>Tasks ({project.items.length})</h3>{!project.items.some(x=>x.workflow_master_id)&&<button className="pri" onClick={()=>{setCreateClient(project.clientId);setMk(true);}}>+ Add task</button>}</div>
          {project.items.map(x=><div className={'project-task'+(x.status==='done'?' project-task-completed':'')} key={x.id}>
            <div className="project-task-check-row">
              <label className="project-task-check" title={x.status==='done'?'Reopen task':'Mark task complete'}>
                <input type="checkbox" checked={x.status==='done'} disabled={completing.has(x.id)}
                  aria-label={(x.status==='done'?'Reopen ':'Complete ')+x.title}
                  onChange={e=>void toggleProjectTask(x,e.currentTarget.checked)} />
              </label>
              <button className="project-task-title" onClick={()=>setOpen(x.id)}>{x.title} <span aria-hidden="true">›</span></button>
            </div>
            <div className="project-task-meta"><span className="tag">{STATUSES.find(([k])=>k===x.status)?.[1]}</span><span>{pname(x.assignee)}</span><span>{x.workflow_master_id?[x.workflow_frequency,x.workflow_hours].filter(Boolean).join(" · "):fd(x.due_date)}</span></div>
            <SopEditor key={x.id} value={x.sop||''} save={v=>saveSop('work_items',x.id,v)}/>
          </div>)}
        </section>
        </div>
      </aside>}
      {w && (
        <aside key={'task:'+w.id} className="work-detail task-detail" aria-labelledby="work-detail-title">
          <div className="work-detail-header">
            <div className="work-detail-heading"><div className="work-detail-identity"><div><h2 id="work-detail-title">{w.title}</h2><p className="mu sm">{w.clients?.workflow_project_name || w.clients?.name || 'No client'}</p></div></div><button className="work-detail-close" onClick={()=>{setProjectId(null);closeDetail();}} aria-label="Close task">Close</button></div>
            <div className="work-detail-actions">{projectId && <button onClick={closeDetail}>← Back to project</button>}<span className="tag">{w.workflow_master_id ? (w.workflow_frequency || 'Workflow master') : w.recurrence !== 'None' ? 'Repeats ' + w.recurrence.toLowerCase() : 'One-off'}</span></div>
          </div>
          <div className="work-detail-body">
          <div className="g2" style={{ marginTop: 14 }}>
            <label>Status<select value={w.status} onChange={e => setStatus(w, e.target.value)}>{STATUSES.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select></label>
            <label>Assignee<select value={w.assignee || ''} onChange={async e => { await sb().from('work_items').update({ assignee: e.target.value || null }).eq('id', w.id); load(); }}><option value="">Unassigned</option>{people.map(p => <option key={p.id} value={p.id}>{p.full_name}</option>)}</select></label>
            <label>Due date<input type="date" value={w.due_date || ''} onChange={async e => { await sb().from('work_items').update({ due_date: e.target.value || null }).eq('id', w.id); load(); }} /></label>
            <label>Repeats<select disabled={Boolean(w.workflow_master_id)} value={w.recurrence} onChange={async e => { await sb().from('work_items').update({ recurrence: e.target.value }).eq('id', w.id); load(); }}>{['None', 'Monthly', 'Quarterly', 'Yearly'].map(x => <option key={x}>{x}</option>)}</select></label>
          </div>
          <section className="blk"><h3>Task SOP</h3><SopEditor key={w.id} value={w.sop||''} save={v=>saveSop('work_items',w.id,v)}/></section>
          <section className="blk"><h3>Checklist <span className="mu sm">{tasks.filter(t => t.done).length} of {tasks.length}</span></h3>
            {tasks.map(t => <div className="checklist-task" key={t.id}><label className={'chk ' + (t.done ? 'dn' : '')}><input type="checkbox" checked={t.done} onChange={() => toggle(t)} /><span>{t.title}</span></label><SopEditor value={t.sop||''} save={v=>saveSop('work_tasks',t.id,v)}/></div>)}
            <form className="row" onSubmit={async e => { e.preventDefault(); if (!newTask.trim()) return; await sb().from('work_tasks').insert({ work_id: w.id, title: newTask.trim(), position: tasks.length }); setNewTask(''); loadTasks(w.id); load(); }}>
              <input value={newTask} onChange={e => setNewTask(e.target.value)} placeholder="Add a task" aria-label="Add a task" /><button>Add</button>
            </form>
          </section>
          <section className="blk"><h3>Linked emails</h3>
            {mails.length ? mails.map(m => <p key={m.id} style={{ margin: '4px 0' }}><a href={`/triage?f=${m.folder}&id=${m.id}`}><Ic k="inbox" /> {m.subject}</a></p>) : <p className="mu sm">None yet. Use Create work on an email to link it.</p>}
          </section>
          </div>
        </aside>
      )}
      </div>
      </div>
      {mk && <CreateWork clients={createClient&&project&&!clients.some(c=>c.id===createClient)?[{id:project.clientId,name:project.title},...clients]:client&&!clients.some(c=>c.id===client.id)?[client,...clients]:clients} initialClient={createClient||clientId||undefined} taskMode={Boolean(createClient)} onClose={closeCreate} onDone={id => { setMk(false); setCreateClient(undefined); load(); setOpen(id); if(wantNew||openId){const p=new URLSearchParams(wsp.toString());p.delete('new');p.set('open',id);router.replace('/work?'+p.toString());} }} />}
    </div>
  );
}

export default function Page() {
  return <Suspense><Work /></Suspense>;
}


