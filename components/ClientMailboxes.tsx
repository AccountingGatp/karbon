'use client';
import Link from 'next/link';
import { useState } from 'react';
import { sb } from '@/lib/supabase/client';
import { useApp } from './Shell';
import { cleanClientDomain } from '@/lib/domains';

// "Email IDs" panel on a client's page in Contacts: which connected mailboxes
// belong to this client. The sidebar groups those mailboxes under the client.
export default function ClientMailboxes({ clientId, clientName, domains: initialDomains }: { clientId: string; clientName: string; domains?: string[] | null }) {
  const { me, mailboxes, reloadMailboxes, toast, refreshCounts } = useApp();
  const [pick, setPick] = useState('');
  const [busy, setBusy] = useState(false);
  const [domains, setDomains] = useState<string[]>(initialDomains || []);
  const [newDomain, setNewDomain] = useState('');

  // Domains: every email from these domains is sorted to this client, in any mailbox.
  const saveDomains = async (next: string[], msg: string) => {
    setBusy(true);
    const { error } = await sb().from('clients').update({ email_domains: next }).eq('id', clientId);
    if (error) { setBusy(false); return toast('Could not save: ' + (error.message.includes('email_domains') ? 'run the database update 20261217140000_client_sorting.sql first' : error.message)); }
    setDomains(next);
    const { data: n } = await sb().rpc('sort_unsorted_threads', { p_client: clientId });
    setBusy(false);
    toast(msg + (n ? ` ${n} existing emails sorted to ${clientName}.` : ''));
    refreshCounts();
  };
  const addDomain = (e: React.FormEvent) => {
    e.preventDefault();
    const d = cleanClientDomain(newDomain);
    if (!d) return toast('Enter a company domain such as eldersberg.com (free providers like gmail.com can\u2019t be used; add the person instead).');
    if (mailboxes.some((m: any) => String(m.email).toLowerCase().endsWith('@' + d))) return toast(`@${d} is your firm\u2019s own domain, so it can\u2019t be used to sort mail to a client.`);
    if (domains.includes(d)) return toast(`${d} is already added.`);
    setNewDomain('');
    saveDomains([...domains, d], `Emails from @${d} now go to ${clientName}.`);
  };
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
        <h3>Email sorting</h3>
        <Link className="sm" href={`/triage?f=inbox&cl=${clientId}`}>Open in Triage</Link>
      </div>
      <p className="sm mu" style={{ marginTop: 0 }}>Emails from this client&apos;s people, its domains and its own email IDs are grouped under {clientName} in the sidebar, including mail that arrives in shared mailboxes like accounting@.</p>
      <h4 className="cmb-sub">Email domains</h4>
      <div className="btns" style={{ marginBottom: 8 }}>
        {domains.length ? domains.map(d => (
          <span key={d} className="chip">@{d}<button className="x" disabled={busy} onClick={() => saveDomains(domains.filter(x => x !== d), `@${d} removed.`)} aria-label={`Remove ${d}`}>×</button></span>
        )) : <span className="mu sm">No domains yet.</span>}
      </div>
      <form className="row" onSubmit={addDomain} style={{ marginBottom: 14 }}>
        <input value={newDomain} onChange={e => setNewDomain(e.target.value)} placeholder="e.g. company.com" aria-label="Add email domain" />
        <button className="pri" disabled={busy || !newDomain.trim()}>Add domain</button>
      </form>
      <div className="cmb-head">
        <h4 className="cmb-sub" style={{ margin: 0 }}>Email IDs</h4>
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
