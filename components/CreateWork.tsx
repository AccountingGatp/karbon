'use client';
import { useEffect, useState } from 'react';
import { sb } from '@/lib/supabase/client';
import { TEMPLATES } from '@/lib/templates';
import { writeSop } from '@/lib/work-projects';
import { useApp } from './Shell';
import { today } from './icons';

type LegacyTemplate = { id: string; name: string; description: string };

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
  const [legacy, setLegacy] = useState<LegacyTemplate[]>([]);
  const [catalogError, setCatalogError] = useState(false);
  const [copyDescription, setCopyDescription] = useState(false);
  const selectedLegacy = legacy.find(t => t.id === k);
  useEffect(() => {
    const controller = new AbortController();
    fetch('/api/work-templates', { signal: controller.signal, cache: 'no-store' })
      .then(r => { if (!r.ok) throw new Error('Catalog unavailable'); return r.json(); })
      .then(data => { if (!controller.signal.aborted) setLegacy(data.templates || []); })
      .catch(() => { if (!controller.signal.aborted) setCatalogError(true); });
    return () => controller.abort();
  }, []);

  const chooseTemplate = (key: string) => {
    const next = legacy.find(t => t.id === key);
    setK(key);
    setRec(TEMPLATES[key]?.recurrence || 'None');
    setCopyDescription(false);
    if (next && (!title.trim() || title === selectedLegacy?.name)) setTitle(next.name);
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    if (!TEMPLATES[k] && !selectedLegacy) return toast('Select a valid template');
    setBusy(true);
    const { data: w, error } = await sb().from('work_items').insert({
      title: title.trim(), client_id: client || null, template: k, assignee: who || null, due_date: due || null, recurrence: rec, created_by: me.id,
      ...(selectedLegacy?.description && copyDescription ? { sop: writeSop({ links: [], notes: 'Archived Karbon template description (unverified):\n' + selectedLegacy.description }) } : {})
    }).select().single();
    if (error) { setBusy(false); return toast('Could not create: ' + error.message); }
    const tasks = (TEMPLATES[k]?.tasks || []).map((t, i) => ({ work_id: w.id, title: t, position: i }));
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
        <label>Template<select value={k} onChange={e => chooseTemplate(e.target.value)}>
          {Object.entries(TEMPLATES).map(([key, t]) => <option key={key} value={key}>{t.name}{t.tasks.length ? ` (${t.tasks.length} tasks)` : ''}</option>)}
          {legacy.length > 0 && <optgroup label="Archived Karbon templates">
            {legacy.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
          </optgroup>}
        </select></label>
        {catalogError && <p role="status" style={{ fontSize: 12 }}>Archived templates could not load. Existing templates are still available.</p>}
        {selectedLegacy && <div style={{ fontSize: 13, marginBottom: 12 }}>
          <p>Imported template. Original checklist and recurrence were not included in the export; add tasks and set repeats as needed.</p>
          {selectedLegacy.description && <>
            <details><summary>View archived description</summary><p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', maxHeight: 180, overflowY: 'auto' }}>{selectedLegacy.description}</p></details>
            <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <input type="checkbox" checked={copyDescription} onChange={e => setCopyDescription(e.target.checked)} style={{ width: 'auto' }} />
              Copy archived description to SOP notes (unverified)
            </label>
          </>}
        </div>}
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
