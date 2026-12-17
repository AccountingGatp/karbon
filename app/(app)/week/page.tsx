'use client';
import { useEffect, useState } from 'react';
import { sb } from '@/lib/supabase/client';
import { useApp } from '@/components/Shell';
import { today } from '@/components/icons';

const fd = (s: string) => new Date(s + 'T00:00').toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' });

export default function Week() {
  const { me, counts } = useApp();
  const [work, setWork] = useState<any[]>([]);
  const [mails, setMails] = useState<any[]>([]);
  const [od, setOd] = useState(0);

  useEffect(() => {
    if (!me) return;
    (async () => {
      const [w, m, o] = await Promise.all([
        sb().from('work_items').select('id,title,due_date,status,clients(name)').eq('assignee', me.id).neq('status', 'done').lte('due_date', today(6)).order('due_date'),
        sb().from('threads').select('id,subject,my_week,folder,clients(name)').not('my_week', 'is', null).or(`assignee.eq.${me.id},assignee.is.null`).order('my_week'),
        sb().from('work_items').select('id', { count: 'exact', head: true }).neq('status', 'done').lt('due_date', today())
      ]);
      setWork(w.data || []); setMails(m.data || []); setOd(o.count || 0);
    })();
  }, [me]);

  const days = Array.from({ length: 7 }, (_, i) => today(i));
  const overdue = work.filter(w => w.due_date < today());
  return (
    <>
      <div className="top"><div><h2>{(me?.full_name || '').split(' ')[0]}&apos;s week</h2><p className="mu">{new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}</p></div></div>
      <div className="stats">
        <div className={od ? 'rd' : ''}><b>{od}</b>Overdue work across firm</div>
        <div><b>{counts.inbox ?? 0}</b>Emails in Triage</div>
        <div><b>{counts.unread ?? 0}</b>Unread</div>
        <div><b>{mails.length}</b>Emails on my week</div>
      </div>
      <h3 style={{ marginBottom: 10 }}>My work by due date</h3>
      <div className="week">
        {overdue.length > 0 && <div className="day od"><h3>Overdue<span>{overdue.length}</span></h3>{overdue.map(w => <a key={w.id} className="card" href={`/work?open=${w.id}`} style={{ textDecoration: 'none', color: 'inherit' }}><b>{w.title}</b><span className="mu sm">{w.clients?.name}</span></a>)}</div>}
        {days.map((d, i) => {
          const it = work.filter(w => w.due_date === d);
          return <div key={d} className="day"><h3>{i === 0 ? 'Today' : fd(d)}<span className="mu">{it.length || ''}</span></h3>
            {it.length ? it.map(w => <a key={w.id} className="card" href={`/work?open=${w.id}`} style={{ textDecoration: 'none', color: 'inherit' }}><b>{w.title}</b><span className="mu sm">{w.clients?.name}</span></a>) : <p className="mu sm">Nothing due</p>}</div>;
        })}
      </div>
      <div className="panel" style={{ marginTop: 22 }}><h3>Emails on my week</h3>
        {mails.length ? mails.map(t => <p key={t.id} style={{ margin: 0, padding: '8px 0', borderBottom: '1px solid var(--ln)' }}><a href={`/triage?f=${t.folder}&id=${t.id}`}>{t.subject}</a> <span className="mu sm">· {t.clients?.name || 'No client'} · {fd(t.my_week)}</span></p>)
          : <p className="mu">Use the checkmark button on an email to plan it into your week.</p>}
      </div>
    </>
  );
}
