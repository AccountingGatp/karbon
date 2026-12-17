'use client';
import { Suspense, useCallback, useEffect, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { sb } from '@/lib/supabase/client';
import { useApp } from '@/components/Shell';
import { Av, rel } from '@/components/icons';

const TABS: Record<string, string> = { my: 'My contacts', people: 'People', orgs: 'Organizations' };
const KINDS = ['Private company', 'LLP', 'Partnership', 'Proprietorship', 'Individual', 'Trust'];

function Contacts() {
  const sp = useSearchParams();
  const router = useRouter();
  const cid = sp.get('c');
  const tab = sp.get('t') || 'my';
  const { toast, q } = useApp();
  const [clients, setClients] = useState<any[]>([]);
  const [ppl, setPpl] = useState<any[]>([]);
  const [add, setAdd] = useState(false);
  const [form, setForm] = useState<any>({ type: 'p', kind: 'Private company' });
  const [detail, setDetail] = useState<any>(null);

  const load = useCallback(async () => {
    const [c, p] = await Promise.all([sb().from('clients').select('*').order('name'), sb().from('contacts').select('*, clients(name)').order('name')]);
    setClients(c.data || []); setPpl(p.data || []);
  }, []);
  useEffect(() => { load(); }, [load]);

  useEffect(() => {
    if (!cid) { setDetail(null); return; }
    (async () => {
      const [th, wk, act] = await Promise.all([
        sb().from('threads').select('id,subject,folder,last_message_at,participants').eq('client_id', cid).order('last_message_at', { ascending: false }).limit(50),
        sb().from('work_items').select('id,title,status,due_date').eq('client_id', cid).order('due_date'),
        sb().from('activity').select('*').eq('client_id', cid).order('created_at', { ascending: false }).limit(30)
      ]);
      setDetail({ threads: th.data || [], work: wk.data || [], act: act.data || [] });
    })();
  }, [cid]);

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.name?.trim()) return;
    if (form.type === 'o') {
      const { error } = await sb().from('clients').insert({ name: form.name.trim(), kind: form.kind, gstin: form.gstin?.trim().toUpperCase() || null, email: form.email?.trim().toLowerCase() || null, phone: form.phone?.trim() || null });
      if (error) return toast(error.message);
    } else {
      const { error } = await sb().from('contacts').insert({ name: form.name.trim(), email: form.email?.trim().toLowerCase() || null, phone: form.phone?.trim() || null, client_id: form.org || null });
      if (error) return toast(error.message);
    }
    toast('Contact added. New emails from this address will be linked automatically.');
    setAdd(false); setForm({ type: 'p', kind: 'Private company' }); load();
  };

  const c = clients.find(x => x.id === cid);
  if (cid && c) return (
    <>
      <button onClick={() => router.push('/contacts')}>← Contacts</button>
      <div className="top" style={{ marginTop: 14 }}>
        <div><h2>{c.name}</h2><p className="mu">{c.kind}{c.gstin ? ' · GSTIN ' + c.gstin : ''}{c.email ? ' · ' + c.email : ''}{c.phone ? ' · ' + c.phone : ''}</p></div>
      </div>
      <div className="two" style={{ marginTop: 0 }}>
        <div className="panel"><h3>Emails</h3>{detail?.threads.length ? detail.threads.map((t: any) => (
          <p key={t.id} style={{ margin: 0, padding: '8px 0', borderBottom: '1px solid var(--ln)' }}><a href={`/triage?f=${t.folder}&id=${t.id}`}>{t.subject}</a><br /><span className="mu sm">{(t.participants || []).join(', ')} · {t.last_message_at ? rel(t.last_message_at) : ''}</span></p>
        )) : <p className="mu">No emails yet.</p>}</div>
        <div className="panel"><h3>Work</h3>{detail?.work.length ? detail.work.map((w: any) => <p key={w.id} style={{ margin: '0 0 8px' }}><a href={`/work?open=${w.id}`}>{w.title}</a> <span className="mu sm">· {w.status}</span></p>) : <p className="mu">No work yet.</p>}</div>
        <div className="panel"><h3>People</h3>{ppl.filter(p => p.client_id === c.id).map(p => <p key={p.id} style={{ margin: '0 0 10px' }}><b>{p.name}</b><br /><span className="mu sm">{p.email || '–'} · {p.phone || '–'}</span></p>)}</div>
        <div className="panel feed"><h3>Timeline</h3>{detail?.act.length ? detail.act.map((a: any) => <p key={a.id}>{a.text}<br /><span className="mu sm">{rel(a.created_at)}</span></p>) : <p className="mu">No activity yet.</p>}</div>
      </div>
    </>
  );

  const orgs = clients.filter(x => x.kind !== 'Individual').map(x => ({ o: 1, id: x.id, n: x.name, e: x.email, ph: x.phone, s: x.kind }));
  const indiv = clients.filter(x => x.kind === 'Individual').map(x => ({ o: 0, id: x.id, n: x.name, e: x.email, ph: x.phone, s: 'Individual client' }));
  const people = [...indiv, ...ppl.map(p => ({ o: 0, id: p.client_id, n: p.name, e: p.email, ph: p.phone, s: p.clients?.name || 'Person' }))];
  const rows = (tab === 'people' ? people : tab === 'orgs' ? orgs : [...orgs, ...people].sort((a, b) => a.n.localeCompare(b.n)))
    .filter(r => !q || [r.n, r.e, r.s].join(' ').toLowerCase().includes(q.toLowerCase()));

  return (
    <>
      <div className="top">
        <div><h2>{TABS[tab]}</h2><p className="mu">{rows.length} contacts</p></div>
        <div className="btns">
          <div className="seg">{Object.entries(TABS).map(([k, l]) => <button key={k} className={tab === k ? 'on' : ''} onClick={() => router.push(k === 'my' ? '/contacts' : `/contacts?t=${k}`)}>{l}</button>)}</div>
          <button className="pri" onClick={() => setAdd(true)}>Add contact</button>
        </div>
      </div>
      <div className="scroll"><table>
        <thead><tr><th>Name</th><th>Email address</th><th>Phone</th></tr></thead>
        <tbody>{rows.map((r, i) => (
          <tr key={i}>
            <td>{r.id ? <a className="cn" href={`/contacts?c=${r.id}`}><Av name={r.n} square={!!r.o} /><span>{r.n}<br /><span className="mu sm">{r.s}</span></span></a>
              : <span className="cn"><Av name={r.n} /><span>{r.n}<br /><span className="mu sm">{r.s}</span></span></span>}</td>
            <td>{r.e || '–'}</td><td>{r.ph || '–'}</td>
          </tr>
        ))}</tbody>
      </table></div>
      {rows.length === 0 && <p className="mu">No contacts yet. Add your clients so their emails link to them automatically.</p>}

      {add && (
        <div className="modal" onClick={e => e.target === e.currentTarget && setAdd(false)}>
          <form onSubmit={save}>
            <h2 style={{ fontSize: 24 }}>Add contact</h2>
            <label>Contact type<select value={form.type} onChange={e => setForm({ ...form, type: e.target.value })}><option value="p">Person</option><option value="o">Organization or client</option></select></label>
            <label>Name<input required value={form.name || ''} onChange={e => setForm({ ...form, name: e.target.value })} /></label>
            <div className="g2">
              <label>Email<input type="email" value={form.email || ''} onChange={e => setForm({ ...form, email: e.target.value })} /></label>
              <label>Phone<input type="tel" value={form.phone || ''} onChange={e => setForm({ ...form, phone: e.target.value })} /></label>
            </div>
            {form.type === 'o' ? (
              <div className="g2">
                <label>Type<select value={form.kind} onChange={e => setForm({ ...form, kind: e.target.value })}>{KINDS.map(k => <option key={k}>{k}</option>)}</select></label>
                <label>GSTIN<input maxLength={15} value={form.gstin || ''} onChange={e => setForm({ ...form, gstin: e.target.value })} /></label>
              </div>
            ) : (
              <label>Works at<select value={form.org || ''} onChange={e => setForm({ ...form, org: e.target.value })}><option value="">Not linked</option>{clients.map(x => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
            )}
            <div className="btns" style={{ justifyContent: 'flex-end' }}><button type="button" onClick={() => setAdd(false)}>Cancel</button><button className="pri">Add contact</button></div>
          </form>
        </div>
      )}
    </>
  );
}

export default function Page() {
  return <Suspense><Contacts /></Suspense>;
}
