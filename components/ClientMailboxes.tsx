'use client';
import Link from 'next/link';
import { useState } from 'react';
import { sb } from '@/lib/supabase/client';
import { useApp } from './Shell';

// "Email IDs" panel on a client's page in Contacts: which connected mailboxes
// belong to this client. The sidebar groups those mailboxes under the client.
export default function ClientMailboxes({ clientId, clientName }: { clientId: string; clientName: string }) {
  const { me, mailboxes, reloadMailboxes, toast } = useApp();
  const [pick, setPick] = useState('');
  const [busy, setBusy] = useState(false);
  const admin = me && ['admin', 'partner'].includes(me.role);
  const linked = mailboxes.filter((m: any) => m.client_id === clientId);
  const free = mailboxes.filter((m: any) => m.client_id !== clientId);

  const save = async (id: string, patch: any, msg: string) => {
    setBusy(true);
    const { error } = await sb().from('mailboxes').update(patch).eq('id', id);
    setBusy(false);
    if (error) return toast('Could not save: ' + (error.message.includes('client_id') ? 'run the database update 20261217120000_mailbox_clients.sql first' : error.message));
    toast(msg);
    await reloadMailboxes();
  };

  return (
    <div className="panel">
      <div className="cmb-head">
        <h3>Email IDs</h3>
        {linked.some((m: any) => m.sync_enabled !== false) && <Link className="sm" href={`/triage?f=inbox&cl=${clientId}`}>Open in Triage</Link>}
      </div>
      {linked.length ? linked.map((m: any) => (
        <div key={m.id} className="cmb-row">
          <div className="cmb-main">
            <b>{m.email}</b>
            <span className="mu sm">{m.sync_enabled === false ? 'Switched off in Settings' : 'Shown in Triage'}</span>
          </div>
          {admin ? (
            <>
              <input className="cmb-label" defaultValue={m.label || ''} placeholder="Short name, e.g. AP" aria-label={`Short name for ${m.email}`}
                onBlur={e => e.target.value.trim() !== (m.label || '') && save(m.id, { label: e.target.value.trim() || null }, 'Short name saved')} />
              <button disabled={busy} onClick={() => save(m.id, { client_id: null }, `${m.email} removed from ${clientName}`)}>Remove</button>
            </>
          ) : m.label ? <span className="chip">{m.label}</span> : null}
        </div>
      )) : <p className="mu">No email IDs linked yet.{admin ? ' Add this client\u2019s mailboxes below to see their mail together in the sidebar.' : ''}</p>}
      {admin && (
        free.length ? (
          <div className="row">
            <select value={pick} onChange={e => setPick(e.target.value)} aria-label="Connected mailbox to add">
              <option value="">Add an email ID…</option>
              {free.map((m: any) => <option key={m.id} value={m.id}>{m.email}{m.client_id ? ' (linked to another client)' : ''}</option>)}
            </select>
            <button className="pri" disabled={!pick || busy} onClick={() => { const id = pick; setPick(''); save(id, { client_id: clientId }, `Added to ${clientName}`); }}>Add</button>
          </div>
        ) : <p className="sm mu" style={{ marginTop: 8 }}>To add more, first connect the mailbox in <Link href="/settings">Settings</Link>.</p>
      )}
    </div>
  );
}
