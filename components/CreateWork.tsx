'use client';
import { useState } from 'react';
import { sb } from '@/lib/supabase/client';
import { TEMPLATES } from '@/lib/templates';
import { useApp } from './Shell';
import { today } from './icons';

// Creates a work item with a template checklist. If a thread is given, links the email to it.
export default function CreateWork({ thread, clients, initialClient, taskMode = false, onClose, onDone }: { thread?: any; clients: any[]; initialClient?: string; taskMode?: boolean; onClose: () => void; onDone: (id: string) => void }) {
  const { me, people, toast } = useApp();
  const [k, setK] = useState(taskMode ? 'custom' : 'gst');
  const [title, setTitle] = useState(thread ? (thread.subject || '').replace(/^((re|fwd?):\s*)+/i, '') : '');
  const [client, setClient] = useState(thread?.client_id || initialClient || '');
  const [who, setWho] = useState(me?.id || '');
  const [due, setDue] = useState(taskMode ? '' : today(7));
  const [rec, setRec] = useState(TEMPLATES[taskMode ? 'custom' : 'gst'].recurrence);
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    setBusy(true);
    const { data: w, error } = await sb().from('work_items').insert({
      title: title.trim(), client_id: client || null, template: k, assignee: who || null, due_date: due || null, recurrence: rec, created_by: me.id
    }).select().single();
    if (error) { setBusy(false); return toast('Could not create: ' + error.message); }
    const tasks = TEMPLATES[k].tasks.map((t, i) => ({ work_id: w.id, title: t, position: i }));
    if (tasks.length) await sb().from('work_tasks').insert(tasks);
    if (thread) await sb().from('threads').update({ work_id: w.id, client_id: thread.client_id || client || null }).eq('id', thread.id);
    if (client) await sb().from('activity').insert({ client_id: client, work_id: w.id, thread_id: thread?.id || null, actor: me.id, text: `Work created: ${w.title}` });
    toast(`Work created with ${tasks.length} tasks` + (thread ? ', linked to this email' : ''));
    onDone(w.id);
  };

  return (
    <div className="modal" onClick={e => e.target === e.currentTarget && onClose()}>
      <form onSubmit={submit}>
        <h2 style={{ fontSize: 24 }}>{taskMode ? 'New project task' : 'New work'}</h2>
        <label>Client<select disabled={Boolean(initialClient)} value={client} onChange={e => setClient(e.target.value)}>
          <option value="">No client</option>{clients.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select></label>
        <label>Template<select value={k} onChange={e => { setK(e.target.value); setRec(TEMPLATES[e.target.value].recurrence); }}>
          {Object.entries(TEMPLATES).map(([key, t]) => <option key={key} value={key}>{t.name}{t.tasks.length ? ` (${t.tasks.length} tasks)` : ''}</option>)}
        </select></label>
        <label>Title<input required value={title} onChange={e => setTitle(e.target.value)} /></label>
        <div className="g2">
          <label>Assignee<select value={who} onChange={e => setWho(e.target.value)}>
            <option value="">Unassigned</option>{people.map(p => <option key={p.id} value={p.id}>{p.full_name}</option>)}
          </select></label>
          <label>Due date<input type="date" value={due} onChange={e => setDue(e.target.value)} /></label>
        </div>
        <label>Repeats<select value={rec} onChange={e => setRec(e.target.value)}>{['None', 'Monthly', 'Quarterly', 'Yearly'].map(x => <option key={x}>{x}</option>)}</select></label>
        <div className="btns" style={{ justifyContent: 'flex-end' }}>
          <button type="button" onClick={onClose}>Cancel</button>
          <button className="pri" disabled={busy}>{busy ? 'Creating…' : taskMode ? 'Add task' : 'Create work'}</button>
        </div>
      </form>
    </div>
  );
}
