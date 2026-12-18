'use client';
// A client's document requests, on the client's page in Contacts.
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { sb } from '@/lib/supabase/client';
import { useApp } from './Shell';
import { STATUS, dueLine } from './RequestCard';

const TAB: Record<string, string> = { waiting: 'waiting', replied: 'replied', no_response: 'no_response', scheduled: 'scheduled', failed: 'failed', complete: 'done', cancelled: 'done' };

export default function ClientRequests({ clientId, clientName, email }: { clientId: string; clientName: string; email?: string | null }) {
  const { compose } = useApp();
  const [reqs, setReqs] = useState<any[] | null>(null);
  const [series, setSeries] = useState<any[]>([]);
  useEffect(() => {
    let alive = true;
    (async () => {
      const [r, s] = await Promise.all([
        sb().from('client_requests').select('id,subject,status,due_date,created_at,client_request_items(done)').eq('client_id', clientId).neq('status', 'cancelled').order('created_at', { ascending: false }).limit(20),
        sb().from('request_series').select('id,name,day_of_month,active').eq('client_id', clientId)
      ]);
      if (!alive) return;
      setReqs(r.error ? [] : r.data || []); setSeries(s.data || []);
    })();
    return () => { alive = false; };
  }, [clientId]);
  return (
    <div className="panel">
      <h3>Document requests</h3>
      {reqs === null ? <p className="mu">Loading…</p> : !reqs.length ? <p className="mu">No requests yet.</p> : reqs.map(r => {
        const its = r.client_request_items || [];
        const [label, cls] = STATUS[r.status] || [r.status, ''];
        return (
          <p key={r.id} className="directory-detail-item">
            <Link href={`/requests?t=${TAB[r.status] || 'waiting'}&id=${r.id}`}>{r.subject}</Link><br />
            <span className={'st sm ' + cls}>{label}</span> <span className="mu sm">· {its.filter((i: any) => i.done).length} of {its.length} received{r.due_date ? ' · ' + dueLine(r) : ''}</span>
          </p>
        );
      })}
      {series.map(s => <p key={s.id} className="mu sm">Every month on day {s.day_of_month}: {s.name}{s.active ? '' : ' (paused)'}</p>)}
      <div className="btns" style={{ marginTop: 8 }}>
        <button className="pri" onClick={() => compose({ kind: 'request', clientId, to: email || undefined })}>Request documents</button>
        <button onClick={() => compose({ kind: 'request', clientId, to: email || undefined, repeat: true })}>Every month…</button>
      </div>
      <span className="sr-only">{clientName}</span>
    </div>
  );
}
