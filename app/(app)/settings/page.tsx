'use client';
import { Suspense, useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { sb } from '@/lib/supabase/client';
import { useApp } from '@/components/Shell';
import { rel } from '@/components/icons';
import { newTeamRegistration, normalizedEmail, pendingTeamRows, type PendingTeamMember } from '@/lib/team-roster';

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
  const [registrations, setRegistrations] = useState<PendingTeamMember[]>([]);
  const [registering, setRegistering] = useState(false);
  const [teamForm, setTeamForm] = useState(false);
  const [newName, setNewName] = useState('');
  const [newEmail, setNewEmail] = useState('');
  const [teamError, setTeamError] = useState('');
  const [rosterError, setRosterError] = useState('');
  const [clients, setClients] = useState<any[]>([]);
  const [prefs, setPrefs] = useState<{ automated: string; sentFromGmail: string } | null>(null);
  const [olderBusy, setOlderBusy] = useState('');

  const admin = me && ['admin', 'partner'].includes(me.role);

  const load = useCallback(async () => {
    const [m, p, pending] = await Promise.all([
      sb().from('mailboxes').select('*').order('position').order('email'),
      sb().from('profiles').select('*').order('full_name'),
      sb().from('team_pending_members').select('email,full_name,created_at').order('full_name')
    ]);
    if (!m.error) setMbs(m.data || []);
    if (!p.error) setTeam(p.data || []);
    if (!pending.error) { setRegistrations(pending.data || []); setRosterError(''); }
    else setRosterError('Could not load pending registrations. Please refresh.');
  }, []);
  useEffect(() => { load(); const timer = setInterval(load, 30000); return () => clearInterval(timer); }, [load]);

  useEffect(() => { sb().from('clients').select('id,name').order('name').limit(5000).then(({ data }: any) => setClients(data || [])); }, []);
  useEffect(() => { fetch('/api/settings/mail').then(r => (r.ok ? r.json() : null)).then(j => j && setPrefs(j)).catch(() => {}); }, []);

  const savePrefs = async (patch: any, msg: string) => {
    const r = await fetch('/api/settings/mail', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(patch) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) return toast(j.error || 'Could not save.');
    if (patch.action) return toast(j.moved ? `${j.moved} automatic emails moved back to Triage.` : 'Nothing to move.');
    setPrefs(j); toast(msg);
  };
  const importOlder = async (m: any, range: string) => {
    if (!range) return;
    if (range !== 'cancel' && !confirm(`Import older mail for ${m.email} (${range === '3m' ? 'last 3 months' : range === '1y' ? 'last year' : 'everything'})? It runs in the background and Triage stays live while it works.`)) return;
    setOlderBusy(m.id);
    try {
      const r = await fetch(`/api/mailboxes/${m.id}/older`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ range }) });
      const j = await r.json().catch(() => ({}));
      toast(j.message || j.error || (r.ok ? 'Done.' : 'Could not start.'));
    } finally { setOlderBusy(''); load(); }
  };
  // What a mailbox is doing, in plain words.
  const statusOf = (m: any) => {
    if (m.sync_enabled === false) return <span className="mu">Off</span>;
    if (m.last_error && !m.last_error.startsWith('Sync paused:')) return <span style={{ color: 'var(--rd)' }} title={m.last_error}>Error: {m.last_error}</span>;
    if (m.last_error) return <span className="mu" title={m.last_error}>{m.last_error}</span>;
    if (m.sync_note) return <span className="sync-note"><span className="dot" />{m.sync_note}</span>;
    if (m.last_synced_at || m.history_id) return 'OK · live';
    return <span className="mu">Starting the first import…</span>;
  };
  const lastSeen = (m: any) => m.last_checked_at || m.last_synced_at;
  const stale = (m: any) => m.sync_enabled !== false && lastSeen(m) && Date.now() - Date.parse(lastSeen(m)) > 15 * 60_000;

  const saveMailbox = async (id: string, patch: any, msg: string) => {
    setMbs(ms => ms.map(m => (m.id === id ? { ...m, ...patch } : m)));
    const { error } = await sb().from('mailboxes').update(patch).eq('id', id);
    toast(error ? 'Could not save: ' + error.message : msg);
    load(); reloadMailboxes();
  };
  const clientName = (id: string) => clients.find(c => c.id === id)?.name || 'Client';

  const pending = pendingTeamRows(team, registrations);
  const registerMember = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!admin || registering) return;
    setRegistering(true); setTeamError('');
    try {
      const row = newTeamRegistration(newName, newEmail, me.email);
      if ([...team, ...registrations].some(p => normalizedEmail(p.email) === row.email)) throw new Error('This email is already on the team.');
      const { error } = await sb().from('team_pending_members').insert(row);
      if (error) throw error;
      setNewName(''); setNewEmail(''); setTeamForm(false);
      toast('Team member added. They can sign in with their company Google account.'); await load();
    } catch (e: any) { setTeamError(e.message || 'Could not add team member.'); }
    finally { setRegistering(false); }
  };
  const removeRegistration = async (email: string) => {
    if (!admin || !window.confirm('Remove this pending registration? This does not delete a Google account.')) return;
    const { error } = await sb().from('team_pending_members').delete().eq('email',email);
    toast(error ? error.message : 'Pending registration removed.');
    if (!error) load();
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
        <p className="mu" style={{ marginTop: 0 }}>Switch off a mailbox to stop syncing it and hide its mail from Triage. To link a client&apos;s email IDs, open the client in <Link href="/contacts?t=orgs">Contacts</Link> and add them under Email IDs.</p>
        <div className="scroll"><table className="mbx-table">
          <thead><tr><th>Mailbox</th><th>Show in Triage</th><th>Client</th><th>Last checked</th><th>Status</th>{admin && <th>Older mail</th>}</tr></thead>
          <tbody>{mbs.map(m => (
            <tr key={m.id} className={m.sync_enabled === false ? 'off' : ''}>
              <td><b>{m.email}</b>{m.label ? <span className="mu sm"> · {m.label}</span> : null}</td>
              <td>{admin ? (
                <label className="switch"><input type="checkbox" checked={m.sync_enabled !== false} onChange={e => saveMailbox(m.id, { sync_enabled: e.target.checked }, e.target.checked ? `${m.email} is on` : `${m.email} is off and hidden from Triage`)} aria-label={`Show ${m.email} in Triage`} /><span /></label>
              ) : (m.sync_enabled === false ? 'Off' : 'On')}</td>
              <td>{m.client_id ? <Link href={`/contacts?c=${m.client_id}`}>{clientName(m.client_id)}</Link> : <span className="mu">Not linked</span>}</td>
              <td className={stale(m) ? 'stale' : ''} title={stale(m) ? 'No contact with Gmail for over 15 minutes. Check the 5-minute timer (SETUP.md, step 5).' : undefined}>{lastSeen(m) ? rel(lastSeen(m)) : 'Not yet'}</td>
              <td>{statusOf(m)}</td>
              {admin && <td>
                {/Importing older/.test(m.sync_note || '')
                  ? <button className="lk" disabled={olderBusy === m.id} onClick={() => importOlder(m, 'cancel')}>Stop</button>
                  : <select value="" disabled={olderBusy === m.id || m.sync_enabled === false} onChange={e => importOlder(m, e.target.value)} aria-label={`Import older mail for ${m.email}`}>
                      <option value="">Import…</option>
                      <option value="3m">Last 3 months</option>
                      <option value="1y">Last year</option>
                      <option value="all">Everything</option>
                    </select>}
              </td>}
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
        <h3>Mail</h3>
        <p className="mu" style={{ marginTop: 0 }}>Choose what shows in Triage for everyone. New mail follows these choices.</p>
        {!prefs ? <p className="mu">Loading…</p> : (
          <div className="mail-prefs">
            <div>
              <b>Automatic mail</b> <span className="mu sm">(no-reply, alerts, newsletters, receipts)</span>
              <div className="seg sm">
                <button disabled={!admin} className={prefs.automated === 'triage' ? 'on' : ''} onClick={() => savePrefs({ automated: 'triage' }, 'Automatic mail now stays in Triage with an FYI tag.')}>Show in Triage with an FYI tag</button>
                <button disabled={!admin} className={prefs.automated === 'low' ? 'on' : ''} onClick={() => savePrefs({ automated: 'low' }, 'Automatic mail now goes to Low priority.')}>Move to Low priority</button>
              </div>
              {admin && prefs.automated === 'triage' && <button className="lk sm" onClick={() => confirm('Move automatic mail that is in Low priority back to Triage?') && savePrefs({ action: 'fyi_to_triage' }, '')}>Move automatic mail already in Low priority back to Triage</button>}
            </div>
            <div>
              <b>Mail sent straight from Gmail</b> <span className="mu sm">(not from Kaarbon)</span>
              <div className="seg sm">
                <button disabled={!admin} className={prefs.sentFromGmail === 'triage' ? 'on' : ''} onClick={() => savePrefs({ sentFromGmail: 'triage' }, 'Mail sent from Gmail now shows in Triage, marked as read.')}>Show in Triage (read)</button>
                <button disabled={!admin} className={prefs.sentFromGmail === 'sent' ? 'on' : ''} onClick={() => savePrefs({ sentFromGmail: 'sent' }, 'Mail sent from Gmail now goes to Sent only.')}>Sent only</button>
              </div>
            </div>
            {!admin && <p className="mu sm">Only admins can change these.</p>}
          </div>
        )}
      </div>

      <div className="panel">
        <div className="team-heading"><h3>Team</h3>{admin && <button onClick={() => { setTeamForm(v => !v); setTeamError(''); }} className="pri">{teamForm ? 'Cancel' : '+ Add team member'}</button>}</div>
        <p className="mu" style={{ marginTop: 0 }}>Team members sign in with their company Google account. Pre-registered members appear below as awaiting sign-in.</p>
        {admin && teamForm && <form className="team-register" onSubmit={registerMember}>
          <label>Full name<input required maxLength={200} value={newName} onChange={e => setNewName(e.target.value)} placeholder="Full name" /></label>
          <label>Company email<input required type="email" value={newEmail} onChange={e => setNewEmail(e.target.value)} placeholder="name@company.com" /></label>
          <button className="pri" type="submit" disabled={registering}>{registering ? 'Adding…' : 'Add member'}</button>
          {teamError && <div className="err" role="alert">{teamError}</div>}
          <p className="mu sm">No email is sent. The member signs in with Google and receives the Associate role.</p>
        </form>}
        {rosterError && <p className="err">{rosterError} <button onClick={load}>Retry</button></p>}
        <div className="scroll"><table>
          <thead><tr><th>Name</th><th>Email</th><th>Role</th><th>Status</th></tr></thead>
          <tbody>{team.map(p => (
            <tr key={p.id}><td>{p.full_name}</td><td>{p.email}</td>
              <td>{admin && p.id !== me.id ? (
                <select value={p.role} onChange={async e => { const { error } = await sb().from('profiles').update({ role: e.target.value }).eq('id', p.id); toast(error ? error.message : 'Role updated'); load(); }} aria-label={`Role for ${p.full_name}`}>
                  {['admin', 'partner', 'manager', 'associate'].map(r => <option key={r}>{r}</option>)}
                </select>) : p.role}</td><td><span className="team-status">Active</span></td></tr>
          ))}
          {pending.map(p => <tr key={'pending:'+p.email}><td>{p.full_name}</td><td>{p.email}</td><td>associate</td><td><div className="team-pending-status"><span className="team-status pending">Awaiting sign-in</span>{admin && <button className="team-remove" onClick={() => removeRegistration(p.email)} aria-label={`Remove pending registration for ${p.full_name}`}>Remove</button>}</div></td></tr>)}
          </tbody>
        </table></div>
      </div>
    </>
  );
}

export default function Page() {
  return <Suspense><Settings /></Suspense>;
}
