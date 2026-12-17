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
  wrong_domain: 'That mailbox is not on your company domain.',
  save_failed: 'Could not save the mailbox. Check the database setup.'
};

function Settings() {
  const sp = useSearchParams();
  const { me, people, toast } = useApp();
  const [mbs, setMbs] = useState<any[]>([]);
  const [team, setTeam] = useState<any[]>(people);
  const [busy, setBusy] = useState(false);
  const admin = me && ['admin', 'partner'].includes(me.role);

  const load = useCallback(async () => {
    const [m, p] = await Promise.all([sb().from('mailboxes').select('*').order('email'), sb().from('profiles').select('*').order('full_name')]);
    setMbs(m.data || []); setTeam(p.data || []);
  }, []);
  useEffect(() => { load(); const timer = setInterval(load, 30000); return () => clearInterval(timer); }, [load]);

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
      <div className="top"><div><h2>Settings</h2><p className="mu">Mailboxes and team</p></div></div>
      {sp.get('connected') && <div className="ok">Connected {sp.get('connected')}. Recent emails are queued for import into Triage. Import runs in small batches automatically.</div>}
      {sp.get('error') && <div className="err">{ERR[sp.get('error')!] || 'Something went wrong.'}</div>}

      <div className="panel" style={{ marginBottom: 20 }}>
        <h3>Connected mailboxes</h3>
        <p className="mu" style={{ marginTop: 0 }}>Emails from these Gmail accounts appear in Triage for the whole team. New mail is fetched every 5 minutes.</p>
        <div className="scroll"><table>
          <thead><tr><th>Mailbox</th><th>Display name on sent emails</th><th>Last sync</th><th>Status</th></tr></thead>
          <tbody>{mbs.map(m => (
            <tr key={m.id}>
              <td>{m.email}</td>
              <td>{admin ? <input defaultValue={m.display_name || ''} onBlur={async e => { await sb().from('mailboxes').update({ display_name: e.target.value }).eq('id', m.id); toast('Saved'); }} aria-label="Display name" /> : m.display_name}</td>
              <td>{m.last_synced_at ? rel(m.last_synced_at) : 'Never'}</td>
              <td>{m.last_error ? <span style={{ color: m.last_error.startsWith('Sync paused:') ? 'var(--mu)' : 'var(--rd)' }} title={m.last_error}>{m.last_error.startsWith('Sync paused:') ? m.last_error : 'Error: ' + m.last_error}</span> : m.last_synced_at ? 'OK' : <span className="mu">Initial import pending</span>}</td>
            </tr>
          ))}</tbody>
        </table></div>
        {mbs.length === 0 && <p className="mu">No mailbox connected yet.</p>}
        <div className="btns" style={{ marginTop: 12 }}>
          {admin && <a href="/api/gmail/connect"><button className="pri">Connect a Gmail mailbox</button></a>}
          <button onClick={syncNow} disabled={busy}>{busy ? 'Syncing…' : 'Sync now'}</button>
        </div>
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
