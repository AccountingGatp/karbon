'use client';
import { Suspense, useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { sb } from '@/lib/supabase/client';
import { useApp } from '@/components/Shell';
import { rel } from '@/components/icons';

const ERR: Record<string, string> = {
  not_allowed: 'Only admins and partners can connect mailboxes.',
  state: 'The Google sign-in expired. Please try again.',
  no_refresh_token: 'Google did not grant offline access. Remove the app at myaccount.google.com/permissions and connect again.',
  wrong_domain: 'That mailbox is not on an allowed domain. Add its domain to ALLOWED_MAILBOX_DOMAINS (see SETUP.md).',
  save_failed: 'Could not save the mailbox. Check the database setup.'
};

function Settings() {
  const sp = useSearchParams();
  const { me, people, toast, reloadMailboxes } = useApp();
  const [mbs, setMbs] = useState<any[]>([]);
  const [team, setTeam] = useState<any[]>(people);
  const [busy, setBusy] = useState(false);
  const [groups, setGroups] = useState<any[]>([]);
  const [groupsReady, setGroupsReady] = useState(true);
  const [clients, setClients] = useState<any[]>([]);
  const [newGroup, setNewGroup] = useState('');
  const admin = me && ['admin', 'partner'].includes(me.role);

  const load = useCallback(async () => {
    const [m, p, g] = await Promise.all([
      sb().from('mailboxes').select('*').order('position').order('email'),
      sb().from('profiles').select('*').order('full_name'),
      sb().from('mailbox_groups').select('*').order('position').order('name')
    ]);
    setMbs(m.data || []); setTeam(p.data || []);
    setGroupsReady(!g.error); setGroups(g.data || []);
  }, []);
  useEffect(() => { load(); const timer = setInterval(load, 30000); return () => clearInterval(timer); }, [load]);

  useEffect(() => { sb().from('clients').select('id,name').order('name').limit(5000).then(({ data }: any) => setClients(data || [])); }, []);

  const saveMailbox = async (id: string, patch: any, msg: string) => {
    setMbs(ms => ms.map(m => (m.id === id ? { ...m, ...patch } : m)));
    const { error } = await sb().from('mailboxes').update(patch).eq('id', id);
    toast(error ? 'Could not save: ' + error.message : msg);
    load(); reloadMailboxes();
  };
  const saveGroup = async (id: string, patch: any) => {
    const { error } = await sb().from('mailbox_groups').update(patch).eq('id', id);
    toast(error ? 'Could not save: ' + (error.code === '23505' ? 'that name is already used' : error.message) : 'Group saved');
    load(); reloadMailboxes();
  };
  const addGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = newGroup.trim();
    if (!name) return;
    const { error } = await sb().from('mailbox_groups').insert({ name, position: groups.length });
    if (error) return toast('Could not add: ' + (error.code === '23505' ? 'that name is already used' : error.message));
    setNewGroup(''); toast(`Group ${name} added. Now choose it for its mailboxes above.`);
    load(); reloadMailboxes();
  };
  const deleteGroup = async (g: any) => {
    if (!window.confirm(`Delete the group ${g.name}? Its mailboxes stay connected and move to “No group”.`)) return;
    const { error } = await sb().from('mailbox_groups').delete().eq('id', g.id);
    toast(error ? 'Could not delete: ' + error.message : 'Group deleted');
    load(); reloadMailboxes();
  };

  const syncNow = async () => {
    setBusy(true);
    try {
      const r = await fetch('/api/sync', { method: 'POST' });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) return toast(j.error || 'Sync failed');
      if (j.busy) return toast('A sync is already running. Please wait for it to finish.');
      const n = Object.values(j.synced || {}).reduce((s: number, v: any) => s + (typeof v === 'number' ? v : 0), 0);
      const statuses = Object.values(j.mailboxes || {}) as any[];
      if (statuses.some(v => v.status === 'error')) toast(`Imported ${n} emails; a mailbox needs attention. See its status below.`);
      else if (statuses.some(v => v.status === 'backoff')) toast(`Imported ${n} emails; Gmail sync is paused temporarily and will retry automatically.`);
      else if (j.remaining || statuses.some(v => v.status === 'pending')) toast(`Imported ${n} emails; remaining mail will be imported automatically.`);
      else toast(`Sync done: ${n} new emails, ${j.sent} scheduled sent, ${j.woke} snoozed returned`);
    } catch {
      toast('Could not reach synchronization service. Please try again later.');
    } finally {
      setBusy(false);
      load();
    }
  };

  return (
    <>
      <div className="top"><div><p className="mu">Connected mailboxes and your team</p></div></div>
      {sp.get('connected') && <div className="ok">Connected {sp.get('connected')}. Recent emails are queued for import into Triage. Import runs in small batches automatically.</div>}
      {sp.get('error') && <div className="err">{ERR[sp.get('error')!] || 'Something went wrong.'}</div>}

      <div className="panel" style={{ marginBottom: 20 }}>
        <h3>Mailboxes</h3>
        <p className="mu" style={{ marginTop: 0 }}>Only mailboxes that are switched on sync and appear in Triage. Put a client&apos;s email IDs in one group to see them together in the sidebar. New mail is fetched every 5 minutes.</p>
        <div className="scroll"><table className="mbx-table">
          <thead><tr><th>Mailbox</th><th>Short name in sidebar</th><th>Client group</th><th>Sync and show</th><th>Name on sent emails</th><th>Last sync</th><th>Status</th></tr></thead>
          <tbody>{mbs.map(m => (
            <tr key={m.id} className={m.sync_enabled === false ? 'off' : ''}>
              <td><b>{m.email}</b></td>
              <td>{admin ? <input defaultValue={m.label || ''} placeholder={m.email.split('@')[0]} onBlur={e => e.target.value !== (m.label || '') && saveMailbox(m.id, { label: e.target.value.trim() || null }, 'Name saved')} aria-label={`Short name for ${m.email}`} /> : (m.label || '—')}</td>
              <td>{admin ? (
                <select value={m.group_id || ''} onChange={e => saveMailbox(m.id, { group_id: e.target.value || null }, e.target.value ? 'Added to group' : 'Removed from group')} aria-label={`Client group for ${m.email}`}>
                  <option value="">No group</option>{groups.map(g => <option key={g.id} value={g.id}>{g.name}</option>)}
                </select>) : (groups.find(g => g.id === m.group_id)?.name || '—')}</td>
              <td>{admin ? (
                <label className="switch"><input type="checkbox" checked={m.sync_enabled !== false} onChange={e => saveMailbox(m.id, { sync_enabled: e.target.checked }, e.target.checked ? `${m.email} is on` : `${m.email} is off and hidden from Triage`)} aria-label={`Sync ${m.email}`} /><span /></label>
              ) : (m.sync_enabled === false ? 'Off' : 'On')}</td>
              <td>{admin ? <input defaultValue={m.display_name || ''} onBlur={e => e.target.value !== (m.display_name || '') && saveMailbox(m.id, { display_name: e.target.value }, 'Saved')} aria-label={`Display name for ${m.email}`} /> : m.display_name}</td>
              <td>{m.last_synced_at ? rel(m.last_synced_at) : 'Never'}</td>
              <td>{m.sync_enabled === false ? <span className="mu">Off</span> : m.last_error ? <span style={{ color: m.last_error.startsWith('Sync paused:') ? 'var(--mu)' : 'var(--rd)' }} title={m.last_error}>{m.last_error.startsWith('Sync paused:') ? m.last_error : 'Error: ' + m.last_error}</span> : m.last_synced_at ? 'OK' : <span className="mu">Initial import pending</span>}</td>
            </tr>
          ))}</tbody>
        </table></div>
        {mbs.length === 0 && <p className="mu">No mailbox connected yet.</p>}
        <div className="btns" style={{ marginTop: 12 }}>
          {admin && <a href="/api/gmail/connect"><button className="pri">Connect a Gmail mailbox</button></a>}
          <button onClick={syncNow} disabled={busy}>{busy ? 'Syncing…' : 'Sync now'}</button>
        </div>
      </div>

      <div className="panel" style={{ marginBottom: 20 }}>
        <h3>Client mailbox groups</h3>
        <p className="mu" style={{ marginTop: 0 }}>For example, a group named Eldersberg holding its three email IDs. Groups show under Triage in the sidebar with their own counts.</p>
        {!groupsReady ? <p className="err">Client mailbox groups need the database update <code>20261217100000_mailbox_groups.sql</code>. Run it in Supabase → SQL Editor.</p> : <>
          <div className="scroll"><table>
            <thead><tr><th>Group</th><th>Client</th><th>Mailboxes</th><th></th></tr></thead>
            <tbody>{groups.map(g => (
              <tr key={g.id}>
                <td>{admin ? <input defaultValue={g.name} onBlur={e => e.target.value.trim() && e.target.value.trim() !== g.name && saveGroup(g.id, { name: e.target.value.trim() })} aria-label="Group name" /> : g.name}</td>
                <td>{admin ? (
                  <select value={g.client_id || ''} onChange={e => saveGroup(g.id, { client_id: e.target.value || null })} aria-label={`Client for ${g.name}`}>
                    <option value="">Not linked</option>{clients.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </select>) : (clients.find(c => c.id === g.client_id)?.name || '—')}</td>
                <td>{mbs.filter(m => m.group_id === g.id).map(m => m.label || m.email).join(', ') || <span className="mu">None yet</span>}</td>
                <td>{admin && <button onClick={() => deleteGroup(g)}>Delete</button>}</td>
              </tr>
            ))}</tbody>
          </table></div>
          {groups.length === 0 && <p className="mu">No groups yet.</p>}
          {admin && (
            <form className="row" style={{ maxWidth: 480 }} onSubmit={addGroup}>
              <input value={newGroup} onChange={e => setNewGroup(e.target.value)} placeholder="New group, e.g. Eldersberg" aria-label="New group name" maxLength={120} />
              <button className="pri" disabled={!newGroup.trim()}>Add group</button>
            </form>
          )}
        </>}
      </div>

      <div className="panel">
        <h3>Team</h3>
        <p className="mu" style={{ marginTop: 0 }}>Anyone with a company Google account can sign in. They appear here after their first sign-in.</p>
        <div className="scroll"><table>
          <thead><tr><th>Name</th><th>Email</th><th>Role</th></tr></thead>
          <tbody>{team.map(p => (
            <tr key={p.id}><td>{p.full_name}</td><td>{p.email}</td>
              <td>{admin && p.id !== me.id ? (
                <select value={p.role} onChange={async e => { const { error } = await sb().from('profiles').update({ role: e.target.value }).eq('id', p.id); toast(error ? error.message : 'Role updated'); load(); }} aria-label={`Role for ${p.full_name}`}>
                  {['admin', 'partner', 'manager', 'associate'].map(r => <option key={r}>{r}</option>)}
                </select>) : p.role}</td></tr>
          ))}</tbody>
        </table></div>
      </div>
    </>
  );
}

export default function Page() {
  return <Suspense><Settings /></Suspense>;
}
