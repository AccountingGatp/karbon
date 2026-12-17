'use client';
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { sb } from '@/lib/supabase/client';
import { FOLDERS } from '@/lib/templates';
import { useApp } from '@/components/Shell';
import { Av, Ic, LabelChip, fut, rel } from '@/components/icons';
import ThreadPane, { moveThreads } from '@/components/ThreadPane';
import { decodeEntities } from '@/lib/text';

const FILTERS: Record<string, [string, (t: any, me: any) => boolean]> = {
  all: ['All', () => true],
  unread: ['Unread', t => t.unread],
  high: ['High priority', t => t.labels?.includes('High priority')],
  reply: ['Needs reply', t => t.labels?.includes('Needs reply')],
  fyi: ['FYI', t => t.labels?.includes('FYI')],
  att: ['Has attachments', t => t.has_attachments],
  mine: ['Assigned to me', (t, me) => t.assignee === me?.id],
  pin: ['Bookmarked', t => t.pinned]
};

function Triage() {
  const sp = useSearchParams();
  const f = sp.get('f') || 'inbox';
  const pre = sp.get('id');
  const { me, toast, refreshCounts, q } = useApp();
  const [rows, setRows] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [sel, setSel] = useState<string | null>(null);
  const [flt, setFlt] = useState('all');
  const [view, setView] = useState<'split' | 'list'>('split');
  const [chk, setChk] = useState<string[]>([]);
  const timer = useRef<any>(null);

  const load = useCallback(async () => {
    let qy = sb().from('threads').select('*, clients(id,name), work_items(id,title)').order('last_message_at', { ascending: false, nullsFirst: false }).limit(300);
    if (f === 'sent') qy = qy.eq('has_outbound', true);
    else if (f === 'drafts') qy = qy.neq('draft', '');
    else qy = qy.eq('folder', f);
    const { data, error } = await qy;
    if (error) toast('Could not load emails: ' + error.message);
    setRows(data || []);
    setLoading(false);
  }, [f, toast]);

  useEffect(() => { setLoading(true); setSel(pre); setChk([]); load(); }, [load, pre]);
  useEffect(() => {
    const ch = sb().channel('triage-' + f).on('postgres_changes', { event: '*', schema: 'public', table: 'threads' }, () => {
      clearTimeout(timer.current); timer.current = setTimeout(load, 400);
    }).subscribe();
    return () => { sb().removeChannel(ch); };
  }, [f, load]);

  const all = useMemo(() => rows.filter(t => {
    if (!q) return true;
    const s = [t.subject, t.snippet, t.clients?.name, ...(t.participants || [])].join(' ').toLowerCase();
    return s.includes(q.toLowerCase());
  }), [rows, q]);
  const list = all.filter(t => FILTERS[flt][1](t, me));
  const th = list.find(t => t.id === sel) || null;

  const open = async (t: any) => {
    setSel(t.id);
    if (view === 'list') setView('split');
    if (t.unread) {
      setRows(rs => rs.map(r => (r.id === t.id ? { ...r, unread: false } : r)));
      await sb().from('threads').update({ unread: false }).eq('id', t.id);
      refreshCounts();
    }
  };

  const nextAfter = (ids: string[]) => {
    if (!sel || !ids.includes(sel)) return sel;
    const i = list.findIndex(t => t.id === sel);
    return [...list.slice(i + 1), ...list.slice(0, Math.max(i, 0)).reverse()].find(t => !ids.includes(t.id))?.id || null;
  };

  const bulk = async (dest: string) => {
    if (dest === 'read') { await sb().from('threads').update({ unread: false }).in('id', chk); toast('Marked read'); }
    else { const n = nextAfter(chk); toast(await moveThreads(chk, dest)); setSel(n); }
    setChk([]); load(); refreshCounts();
  };

  const onMoved = (ids: string[]) => { const n = nextAfter(ids); setSel(n); load(); refreshCounts(); };

  // keyboard: j/k move, e clear, r reply handled in pane
  useEffect(() => {
    const h = async (e: KeyboardEvent) => {
      const tg = e.target as HTMLElement;
      if (tg.closest('input,textarea,select') || e.metaKey || e.ctrlKey || e.altKey) return;
      const i = list.findIndex(t => t.id === sel);
      if (e.key === 'j' || e.key === 'k') {
        const t = list[Math.max(0, Math.min(list.length - 1, i + (e.key === 'j' ? 1 : -1)))];
        if (t) open(t);
      } else if (e.key === 'e' && sel) {
        toast(await moveThreads([sel], 'cleared')); onMoved([sel]);
      }
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  });

  const n = chk.length;
  return (
    <div className="tg">
      <div className="tgh">
        <select className="big" value={flt} onChange={e => { setFlt(e.target.value); setChk([]); }} aria-label="Filter conversations">
          {Object.entries(FILTERS).map(([k, [l, fn]]) => <option key={k} value={k}>{l} – {all.filter(t => fn(t, me)).length}</option>)}
        </select>
        <span className="sp" />
        <div className="seg">
          <button className={view === 'list' ? 'on' : ''} onClick={() => setView('list')}>List</button>
          <button className={view === 'split' ? 'on' : ''} onClick={() => setView('split')}>Split</button>
        </div>
      </div>
      <div className="tgb">
        <input type="checkbox" aria-label="Select all" checked={n > 0 && n === list.length} onChange={e => setChk(e.target.checked ? list.map(t => t.id) : [])} />
        <span>{n ? `${n} selected` : 'No items selected'}</span>
        {n > 0 && (
          <div className="btns">
            {f !== 'cleared' && <button onClick={() => bulk('cleared')}><Ic k="check" />Clear</button>}
            {f !== 'later' && <button onClick={() => bulk('tm')}><Ic k="clock" />Later</button>}
            {f !== 'low' && <button onClick={() => bulk('low')}><Ic k="down" />Low priority</button>}
            {f !== 'inbox' && <button onClick={() => bulk('inbox')}><Ic k="inbox" />Move to Triage</button>}
            <button onClick={() => bulk('read')}>Mark read</button>
          </div>
        )}
        <span className="sp" />
        <span className="mu">{list.length ? `1–${list.length} of ${list.length}` : '0 of 0'}</span>
      </div>
      <div className={`tgm ${view} ${th ? 'has' : ''}`}>
        <div className="tl">
          {loading ? <div className="loading">Loading emails…</div> : list.length === 0 ? (
            <div className="empty">{f === 'inbox' ? 'Triage is clear.' : 'Nothing here.'}</div>
          ) : list.map(t => (
            <div key={t.id} className={`ml ${t.id === sel ? 'on' : ''} ${t.unread ? 'un' : ''}`} onClick={() => open(t)}>
              <input type="checkbox" aria-label="Select conversation" checked={chk.includes(t.id)} onClick={e => e.stopPropagation()}
                onChange={e => setChk(c => (e.target.checked ? [...c, t.id] : c.filter(x => x !== t.id)))} />
              <Av name={(t.participants || []).find((p: string) => p !== 'Me') || me?.full_name || 'Me'} />
              <div className="mb">
                <div className="r1"><b>{(t.participants || []).join(', ') || '—'}</b>{t.message_count > 1 && <span className="mu">{t.message_count}</span>}
                  <span className="tm">{f === 'later' && t.snooze_until ? 'Returns ' + fut(t.snooze_until) : t.last_message_at ? rel(t.last_message_at) : ''}</span></div>
                <div className="r2">{t.subject}</div>
                <div className="r3"><span className="sn">{f === 'drafts' ? 'Draft: ' + t.draft : decodeEntities(t.snippet)}</span>
                  {t.pinned && <Ic k="book" />}{t.has_attachments && <Ic k="clip" />}{t.labels?.[0] && <LabelChip l={t.labels[0]} />}</div>
              </div>
            </div>
          ))}
        </div>
        {view === 'split' && (th
          ? <ThreadPane key={th.id} t={th} onChanged={load} onMoved={onMoved} onBack={() => setSel(null)} />
          : <><div className="tv"><div className="empty"><div><p style={{ fontSize: 17, margin: '0 0 6px' }}>No conversation selected</p><p className="kb">Shortcuts: j and k to move, e to clear, r to reply</p></div></div></div><aside className="tc"><div className="empty">Details appear here</div></aside></>)}
      </div>
    </div>
  );
}

export default function Page() {
  return <Suspense><Triage /></Suspense>;
}
