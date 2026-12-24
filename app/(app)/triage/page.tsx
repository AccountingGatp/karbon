'use client';
import Link from 'next/link';
import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { sb } from '@/lib/supabase/client';
import { useApp } from '@/components/Shell';
import { Av, Ic, LabelChip, fut, rel } from '@/components/icons';
import ThreadPane, { destFolder, moveThreads, snoozeUntil } from '@/components/ThreadPane';
import { decodeEntities } from '@/lib/text';
import { assigneeFilter, buildScope, inScope, mergeRows, nextSelection, scopeKey, withAssignee, type Scope } from '@/lib/thread-list';
import { prefetchThread } from '@/lib/thread-cache';
import { groupSelection } from '@/lib/triage-groups';

const FILTERS: Record<string, [string, (t: any, me: any) => boolean]> = {
  all: ['All', () => true],
  unread: ['Unread', t => t.unread],
  high: ['High priority', t => t.labels?.includes('High priority')],
  reply: ['Needs reply', t => t.labels?.includes('Needs reply')],
  fyi: ['FYI', t => t.labels?.includes('FYI')],
  nofyi: ['Hide FYI', t => !t.labels?.includes('FYI')],
  att: ['Has attachments', t => t.has_attachments],
  pin: ['Bookmarked', t => t.pinned]
};
const SELECT = '*, clients(id,name), work_items(id,title)';
const PAGE = 100;

function SkeletonRows() {
  return (
    <div aria-busy="true" aria-label="Loading emails">
      {Array.from({ length: 8 }).map((_, i) => (
        <div key={i} className="ml sk-row">
          <span className="sk sk-cb" /><span className="sk sk-av" />
          <div className="mb"><div className="sk sk-line w60" /><div className="sk sk-line w90" /><div className="sk sk-line w70" /></div>
        </div>
      ))}
    </div>
  );
}

function Triage() {
  const sp = useSearchParams();
  const f = sp.get('f') || 'inbox';
  const pre = sp.get('id');
  const g = sp.get('cl');
  const mbp = sp.get('mb');
  const grp = sp.get('grp');
  const member = sp.get('member');
  const asParam = sp.get('as');
  const router = useRouter();
  const { me, people, toast, refreshCounts, q, mailboxes, mailboxesReady: boxesReady, clientGroups, groupsReady, reloadMailboxes } = useApp();
  const asg = assigneeFilter(asParam, me?.id);
  const mailboxesReady = boxesReady && (!grp || groupsReady) && (asParam !== 'me' || !!me);
  const selectedGroup = useMemo(() => groupSelection(clientGroups, grp, member), [grp, member, clientGroups]);
  const built = useMemo(() => buildScope(mailboxes, f, grp ? null : g, mbp,
    grp ? selectedGroup.clientIds : null, grp ? selectedGroup.emails : null,
    grp ? {groupId:grp, memberId:member} : undefined), [mailboxes, f, g, mbp, grp, member, selectedGroup]);
  const builtAs = useMemo(() => withAssignee(built, asg), [built, asg]);
  const key = scopeKey(builtAs);
  const scope: Scope = useMemo(() => builtAs, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  const mailboxIds = scope.mailboxIds;
  const idsKey = Array.from(mailboxIds).sort().join(',');
  const scopeRef = useRef(scope); scopeRef.current = scope;
  const keyRef = useRef(key); keyRef.current = key;
  const loadSequence = useRef(0);

  const [rows, setRows] = useState<any[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [moreBusy, setMoreBusy] = useState(false);
  const [sel, setSel] = useState<string | null>(pre);
  const [flt, setFlt] = useState('all');
  const [view, setView] = useState<'split' | 'list'>('split');
  const [chk, setChk] = useState<string[]>([]);
  const rowsRef = useRef<any[]>([]); rowsRef.current = rows;

  const query = useCallback((opts?: any) => {
    let qy = (scope.groupId
      ? sb().rpc('triage_group_threads', { p_group_id: scope.groupId, p_member_id: scope.memberId || null }, opts).select(SELECT)
      : sb().from('threads').select(SELECT, opts)).in('mailbox_id', idsKey ? idsKey.split(',') : []);
    if (scope.groupId) { /* membership already filtered by the database */ }
    else if (scope.unsorted) qy = qy.is('client_id', null);
    else if (scope.clientIds) {
      const ids = Array.from(scope.clientIds);
      const own = Array.from(scope.clientBoxIds || []);
      const parts = [ids.length ? `client_id.in.(${ids.join(',')})` : '', own.length ? `mailbox_id.in.(${own.join(',')})` : ''].filter(Boolean);
      qy = parts.length ? qy.or(parts.join(',')) : qy.eq('id', '00000000-0000-0000-0000-000000000000'); // empty group: nothing to show
    }
    if (scope.assignee !== undefined) qy = scope.assignee === null ? qy.is('assignee', null) : qy.eq('assignee', scope.assignee);
    if (f === 'sent') qy = qy.eq('has_outbound', true);
    else if (f === 'drafts') qy = qy.neq('draft', '');
    else qy = qy.eq('folder', f);
    return qy.order('last_message_at', { ascending: false, nullsFirst: false }).order('id');
  }, [f, idsKey, scope]);

  // Full load only when the folder or mailbox scope changes; quiet reloads keep the list on screen.
  const load = useCallback(async (quiet = false) => {
    if (!mailboxesReady) return;
    const sequence = ++loadSequence.current;
    if (!idsKey) { setRows([]); setTotal(0); setLoading(false); return; }
    if (!quiet) setLoading(true);
    const size = Math.max(PAGE, quiet ? rowsRef.current.length : 0);
    const { data, error, count } = await query({ count: 'exact' }).range(0, size - 1);
    if (sequence !== loadSequence.current || keyRef.current !== key) return;
    if (error) { toast('Could not load emails: ' + error.message); setLoading(false); return; }
    setRows(data || []);
    setTotal(count ?? (data || []).length);
    setLoading(false);
  }, [mailboxesReady, idsKey, query, toast, key]);

  useEffect(() => { setChk([]); setRows([]); setTotal(0); setMoreBusy(false); load(false); }, [load]);
  useEffect(() => { setSel(pre); }, [pre, f, g, mbp, grp, member, asParam]);
  const setAssigneeView = (v: string) => {
    const u = new URLSearchParams(sp.toString());
    if (v) u.set('as', v); else u.delete('as');
    u.delete('id');
    router.push('/triage?' + u.toString());
  };
  const pname = (id: string) => people.find((p: any) => p.id === id)?.full_name || 'Someone';
  const bulkAssign = async (who: string) => {
    const ids = chk;
    const id = who === 'none' ? null : who;
    const snapshot = rowsRef.current;
    const changes = snapshot.filter(r => ids.includes(r.id)).map(r => ({ ...r, assignee: id, assigned_by: id ? me?.id : null, assigned_at: id ? new Date().toISOString() : null }));
    if (sel && ids.includes(sel) && changes.some(r => !inScope(r, scopeRef.current))) setSel(nextSelection(list, sel, ids));
    setRows(rs => mergeRows(rs, changes, scopeRef.current));
    setChk([]);
    const { error } = await sb().from('threads').update({ assignee: id }).in('id', ids);
    if (error) { setRows(snapshot); return toast('Could not assign: ' + error.message); }
    const lb = ids.length > 1 ? `${ids.length} conversations` : 'Conversation';
    toast(id ? `${lb} assigned to ${id === me?.id ? 'you' : pname(id)}` : `${lb} unassigned`);
    refreshCounts();
  };
  const [sorting, setSorting] = useState(false);
  const sortNow = async () => {
    setSorting(true);
    const { data, error } = await sb().rpc('sort_unsorted_threads', { p_client: null });
    setSorting(false);
    if (error) return toast('Could not sort: ' + (error.message.includes('sort_unsorted_threads') ? 'run the database update 20261217140000_client_sorting.sql first' : error.message));
    toast(data ? `${data} emails sorted into clients` : 'Nothing new to sort. Add domains or people to clients in Contacts.');
    load(true); refreshCounts();
  };

  const loadMore = async () => {
    setMoreBusy(true);
    const from = rowsRef.current.length;
    const { data, error } = await query().range(from, from + PAGE - 1);
    if (keyRef.current !== key) return;
    setMoreBusy(false);
    if (error) return toast('Could not load more: ' + error.message);
    setRows(rs => mergeRows(rs, data || [], scopeRef.current));
  };

  // Live updates: changed conversations are re-read in one small batch and merged in place.
  useEffect(() => {
    if (!mailboxesReady) return;
    const pending = new Set<string>();
    const removed = new Set<string>();
    let timer: any;
    let alive = true;
    const flush = async () => {
      const ids = Array.from(pending); pending.clear();
      const gone = Array.from(removed); removed.clear();
      let fresh: any[] = [];
      if (ids.length) {
        const { data } = await sb().from('threads').select(SELECT).in('id', ids);
        fresh = data || [];
        const got = new Set(fresh.map(r => r.id));
        ids.forEach(id => { if (!got.has(id)) gone.push(id); });
      }
      if (!alive || keyRef.current !== key) return;
      setRows(rs => {
        const before = new Set(rs.map(r => r.id));
        const next = mergeRows(rs, fresh, scopeRef.current, gone);
        const after = new Set(next.map(r => r.id));
        let delta = 0;
        after.forEach(id => { if (!before.has(id)) delta++; });
        before.forEach(id => { if (!after.has(id)) delta--; });
        if (delta) setTotal(t => Math.max(next.length, t + delta));
        return next;
      });
    };
    const ch = sb().channel('triage-live-' + Math.random().toString(36).slice(2))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'threads' }, (p: any) => {
        const row = p.new && p.new.id ? p.new : null;
        const id = row?.id || p.old?.id;
        if (!id) return;
        if (p.eventType === 'DELETE') removed.add(id);
        else if (scopeRef.current.mailboxIds.has(row.mailbox_id) || rowsRef.current.some(r => r.id === id)) pending.add(id);
        else return;
        clearTimeout(timer); timer = setTimeout(flush, 300);
      })
      .subscribe();
    // Self-heal if the connection dropped while the tab was in the background.
    const onFocus = () => load(true);
    window.addEventListener('focus', onFocus);
    const iv = setInterval(() => { if (document.visibilityState === 'visible') load(true); }, 120000);
    return () => { alive = false; clearTimeout(timer); sb().removeChannel(ch); window.removeEventListener('focus', onFocus); clearInterval(iv); };
  }, [mailboxesReady, load, key]);

  const all = useMemo(() => rows.filter(t => {
    if (!q) return true;
    const s = [t.subject, t.snippet, t.clients?.name, ...(t.participants || [])].join(' ').toLowerCase();
    return s.includes(q.toLowerCase());
  }), [rows, q]);
  const list = useMemo(() => all.filter(t => FILTERS[flt][1](t, me)), [all, flt, me]);
  const th = list.find(t => t.id === sel) || rows.find(t => t.id === sel) || null;
  const mbById = useMemo(() => new Map(mailboxes.map((m: any) => [m.id, m])), [mailboxes]);
  const showMailboxTag = !mbp && mailboxes.filter((m: any) => m.sync_enabled !== false).length > 1;

  // Warm the next email while the current one is read.
  useEffect(() => {
    const i = list.findIndex(t => t.id === sel);
    if (i >= 0) prefetchThread(list[i + 1]?.id);
  }, [sel, list]);

  const patch = useCallback((id: string, p: any) => {
    const cur = rowsRef.current.find(r => r.id === id);
    if (!cur) return;
    const merged = { ...cur, ...p };
    if (!inScope(merged, scopeRef.current) && sel === id) setSel(nextSelection(list, sel, [id]));
    setRows(rs => mergeRows(rs, [merged], scopeRef.current));
  }, [list, sel]);

  const refreshRow = useCallback(async (id: string) => {
    const { data } = await sb().from('threads').select(SELECT).eq('id', id).maybeSingle();
    setRows(rs => mergeRows(rs, data ? [data] : [], scopeRef.current, data ? [] : [id]));
  }, []);

  const open = (t: any) => {
    setSel(t.id);
    if (view === 'list') setView('split');
    if (t.unread) {
      setRows(rs => rs.map(r => (r.id === t.id ? { ...r, unread: false } : r)));
      sb().from('threads').update({ unread: false }).eq('id', t.id).then(() => refreshCounts());
    }
  };

  // Optimistic move: rows leave at once, the next email opens, the database follows.
  const doMove = useCallback(async (ids: string[], dest: string) => {
    const snapshot = rowsRef.current;
    const folder = destFolder(dest);
    const until = snoozeUntil(dest);
    const changes = snapshot.filter(r => ids.includes(r.id)).map(r => ({ ...r, folder, snooze_until: until }));
    if (sel && ids.includes(sel) && changes.some(r => !inScope(r, scopeRef.current))) setSel(nextSelection(list, sel, ids));
    setRows(rs => mergeRows(rs, changes, scopeRef.current));
    setChk([]);
    try { toast(await moveThreads(ids, dest)); }
    catch (e: any) { setRows(snapshot); toast('Could not move: ' + (e?.message || 'network error')); }
    refreshCounts();
  }, [list, sel, toast, refreshCounts]);

  const bulk = async (dest: string) => {
    if (dest === 'read') {
      const ids = chk;
      setRows(rs => rs.map(r => (ids.includes(r.id) ? { ...r, unread: false } : r)));
      setChk([]);
      const { error } = await sb().from('threads').update({ unread: false }).in('id', ids);
      toast(error ? 'Could not mark read: ' + error.message : 'Marked read');
      refreshCounts();
    } else doMove(chk, dest);
  };

  // keyboard: j/k move, e clear (r reply is handled in the email pane)
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      const tg = e.target as HTMLElement;
      if (tg.closest('input,textarea,select,[contenteditable=true]') || e.metaKey || e.ctrlKey || e.altKey) return;
      const i = list.findIndex(t => t.id === sel);
      if (e.key === 'j' || e.key === 'k') {
        const t = list[Math.max(0, Math.min(list.length - 1, i + (e.key === 'j' ? 1 : -1)))];
        if (t) { open(t); document.querySelector(`[data-row="${t.id}"]`)?.scrollIntoView({ block: 'nearest' }); }
      } else if (e.key === 'e' && sel && f !== 'cleared') doMove([sel], 'cleared');
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  });

  const n = chk.length;
  const shownTotal = Math.max(total, rows.length);
  const noMailbox = mailboxesReady && !idsKey;
  // Live mail: while Triage is open, ask Gmail for new mail now and every minute
  // (shared by the team: each mailbox is checked at most every 30 seconds).
  const [, tick] = useState(0);
  const [checking, setChecking] = useState(false);
  const quietLoadRef = useRef(load); quietLoadRef.current = load;
  useEffect(() => {
    let alive = true, running = false;
    const kick = async () => {
      if (running || document.visibilityState !== 'visible') return;
      running = true; setChecking(true);
      try {
        const response = await fetch('/api/sync/kick', { method: 'POST' });
        if (alive) {
          await reloadMailboxes();
          if (response.ok) {
            // Realtime normally updates the rows; a quiet reload also catches
            // imports if the Realtime socket was disconnected.
            await quietLoadRef.current(true);
          }
        }
      }
      catch { /* the background run is the safety net */ }
      finally { running = false; if (alive) setChecking(false); }
    };
    kick();
    const every = setInterval(kick, 60_000);
    const clock = setInterval(() => tick(x => x + 1), 30_000);
    const onVis = () => { if (document.visibilityState === 'visible') kick(); };
    document.addEventListener('visibilitychange', onVis);
    return () => { alive = false; clearInterval(every); clearInterval(clock); document.removeEventListener('visibilitychange', onVis); };
  }, [reloadMailboxes]);
  // One plain-language status line for all watched mailboxes, worst news first.
  const watched = mailboxes.filter((m: any) => m.sync_enabled !== false);
  const short = (m: any) => m.label || String(m.email).split('@')[0];
  const lastOf = (m: any) => Date.parse(m.last_checked_at || m.last_synced_at || '') || 0;
  const ago = (ms: number) => { const m = Math.round((Date.now() - ms) / 60000); return m < 1 ? 'just now' : m === 1 ? '1 min ago' : m < 60 ? `${m} min ago` : m < 2880 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`; };
  const liveState = (() => {
    if (!watched.length || !mailboxesReady) return null;
    // The database update for live status has not been run yet.
    if (watched.some((m: any) => !('last_checked_at' in m)))
      return { cls: 'bad', text: 'Live status needs the latest database update', href: '/settings', tip: 'An admin runs supabase/migrations/20261221100000_live_sync.sql in Supabase → SQL Editor (see SETUP.md). Mail keeps arriving meanwhile.' };
    const stale = watched.filter((m: any) => lastOf(m) && Date.now() - lastOf(m) > 15 * 60_000);
    const failing = watched.filter((m: any) => m.last_error && (!lastOf(m) || Date.now() - lastOf(m) > 10 * 60_000));
    const problem = failing[0] || stale[0];
    if (problem) return { cls: 'bad', text: lastOf(problem) ? `${short(problem)}: no new mail check for ${ago(lastOf(problem)).replace(' ago', '')}` : `${short(problem)} can't sync — open Settings`, href: '/settings', tip: problem.last_error || 'Open Settings to see this mailbox.' };
    const retry = watched.find((m: any) => m.last_error);
    if (retry) return { cls: 'busy', text: `${short(retry)}: retrying sync…`, href: '/settings', tip: retry.last_error };
    const fresh = watched.filter((m: any) => !lastOf(m));
    if (fresh.length) return { cls: 'busy', text: checking ? `Connecting ${short(fresh[0])}…` : `Connecting ${short(fresh[0])} — first mail in a minute or two` };
    const oldest = Math.min(...watched.map(lastOf));
    // The every-minute check runs quietly; only say so when the last check is not recent.
    if (checking && Date.now() - oldest > 2 * 60_000) return { cls: 'busy', text: 'Checking for new mail…' };
    const importing = watched.find((m: any) => m.sync_note);
    const n = importing && /([\d,]+) imported/.exec(importing.sync_note || '');
    return { cls: '', text: `${importing ? 'Syncing' : 'Up to date'} · checked ${ago(oldest)}`, sub: importing ? (n ? `recent mail loading (${n[1]} so far)` : importing.sync_note) : '' };
  })();
  const liveTip = watched.map((m: any) => `${m.email}: ${m.last_error && !m.sync_note ? 'problem – ' + m.last_error : m.sync_note || (lastOf(m) ? 'checked ' + ago(lastOf(m)) : 'not checked yet')}`).join('\n');

  const firstLoad = (loading || !mailboxesReady) && !rows.length;
  return (
    <div className="tg">
      <div className="tgh">
        <select className="big" value={flt} onChange={e => { setFlt(e.target.value); setChk([]); }} aria-label="Filter conversations">
          {Object.entries(FILTERS).map(([k, [l, fn]]) => <option key={k} value={k}>{firstLoad ? l : `${l} – ${k === 'all' ? shownTotal : all.filter(t => fn(t, me)).length}`}</option>)}
        </select>
        <select className="asv" value={asParam || ''} onChange={e => setAssigneeView(e.target.value)} aria-label="Show conversations assigned to">
          <option value="">Assignee: anyone</option>
          <option value="me">Assigned to me</option>
          <option value="none">Unassigned</option>
          {people.filter((p: any) => p.id !== me?.id).map((p: any) => <option key={p.id} value={p.id}>Assigned to {p.full_name || p.email}</option>)}
        </select>
        {liveState && (
          <span className={'livebar ' + liveState.cls} title={liveState.tip || liveTip} role="status" aria-live="polite">
            <span className="dot" />
            {liveState.href ? <a href={liveState.href}>{liveState.text}</a> : <span>{liveState.text}</span>}
            {liveState.sub && <span className="livebar-sub">· {liveState.sub}</span>}
          </span>
        )}
        <span className="sp" />
        {scope.unsorted && <button className="sortnow" onClick={sortNow} disabled={sorting}>{sorting ? 'Sorting…' : 'Sort into clients'}</button>}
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
            <select className="bas" value="" onChange={e => e.target.value && bulkAssign(e.target.value)} aria-label="Assign selected">
              <option value="">Assign…</option>
              {me && <option value={me.id}>Me</option>}
              {people.filter((p: any) => p.id !== me?.id).map((p: any) => <option key={p.id} value={p.id}>{p.full_name || p.email}</option>)}
              <option value="none">Unassign</option>
            </select>
          </div>
        )}
        <span className="sp" />
        <span className="mu">{firstLoad ? '' : list.length ? `1–${list.length} of ${flt === 'all' && !q ? shownTotal : list.length}` : '0 of 0'}</span>
      </div>
      <div className={`tgm ${view} ${th ? 'has' : ''}`}>
        <div className="tl">
          {loading && !rows.length ? <SkeletonRows /> : noMailbox ? (
            <div className="empty"><div><p style={{ fontSize: 16, margin: '0 0 6px' }}>No mailbox is switched on here</p><p className="kb">An admin can turn mailboxes on in Settings → Mailboxes.</p></div></div>
          ) : list.length === 0 ? (
            <div className="empty">{grp && !selectedGroup.selected.length ? <div><p style={{ fontSize: 16, margin: '0 0 6px' }}>{member ? 'This group member is no longer available' : 'This group has no members yet'}</p><p className="kb"><Link href={`/contacts?t=groups&g=${grp}`}>Manage group members</Link></p></div> : grp ? <div><p style={{ fontSize: 16, margin: '0 0 6px' }}>No matching emails in this folder</p><p className="kb">{selectedGroup.selected.every(m => !m.email && !m.client_id) ? 'Add an email address to a member in Contacts.' : 'Emails sent by or to group members appear here automatically.'}</p></div> : asParam === 'me' && f === 'inbox' ? <div><p style={{ fontSize: 16, margin: '0 0 6px' }}>Nothing assigned to you</p><p className="kb">When someone assigns you an email, it shows up here.</p></div> : scope.unsorted && f === 'inbox' ? <div><p style={{ fontSize: 16, margin: '0 0 6px' }}>Everything is sorted</p><p className="kb">New mail from unknown senders will appear here.</p></div> : f === 'inbox' ? 'Triage is clear.' : 'Nothing here.'}</div>
          ) : (
            <>
              {list.map(t => {
                const mbx: any = mbById.get(t.mailbox_id);
                return (
                  <div key={t.id} data-row={t.id} className={`ml ${t.id === sel ? 'on' : ''} ${t.unread ? 'un' : ''}`} onClick={() => open(t)} onMouseEnter={() => prefetchThread(t.id)}>
                    <input type="checkbox" aria-label="Select conversation" checked={chk.includes(t.id)} onClick={e => e.stopPropagation()}
                      onChange={e => setChk(c => (e.target.checked ? [...c, t.id] : c.filter(x => x !== t.id)))} />
                    <Av name={(t.participants || []).find((p: string) => p !== 'Me') || me?.full_name || 'Me'} />
                    <div className="mb">
                      <div className="r1"><b>{(t.participants || []).join(', ') || '—'}</b>{t.message_count > 1 && <span className="mu">{t.message_count}</span>}
                        <span className="tm">{f === 'later' && t.snooze_until ? 'Returns ' + fut(t.snooze_until) : t.last_message_at ? rel(t.last_message_at) : ''}</span></div>
                      <div className="r2">{t.subject}</div>
                      <div className="r3"><span className="sn">{f === 'drafts' ? 'Draft: ' + t.draft : decodeEntities(t.snippet)}</span>
                        {(!scope.clientIds || scope.clientIds.size > 1) && t.clients?.name ? <span className="chip cl" title="Client">{t.clients.name}</span>
                          : showMailboxTag && mbx && <span className="chip mbx" title={mbx.email}>{mbx.label || mbx.email.split('@')[0]}</span>}
                        {t.pinned && <Ic k="book" />}{t.has_attachments && <Ic k="clip" />}{t.labels?.[0] && <LabelChip l={t.labels[0]} />}
                        {t.assignee && <span className={'asn' + (t.assignee === me?.id ? ' me' : '')} title={'Assigned to ' + (t.assignee === me?.id ? 'you' : pname(t.assignee))}><Av name={pname(t.assignee)} /></span>}</div>
                    </div>
                  </div>
                );
              })}
              {rows.length < total && !q && flt === 'all' && (
                <div className="more"><button onClick={loadMore} disabled={moreBusy}>{moreBusy ? 'Loading…' : `Load ${Math.min(PAGE, total - rows.length)} more`}</button></div>
              )}
            </>
          )}
        </div>
        {view === 'split' && (th
          ? <ThreadPane key={th.id} t={th} onPatch={patch} onMove={doMove} onRefresh={refreshRow} onBack={() => setSel(null)} />
          : <><div className="tv"><div className="empty"><div><p style={{ fontSize: 17, margin: '0 0 6px' }}>No conversation selected</p><p className="kb">Shortcuts: j and k to move, e to clear, r to reply</p></div></div></div><aside className="tc"><div className="empty">Details appear here</div></aside></>)}
      </div>
    </div>
  );
}

export default function Page() {
  return <Suspense><Triage /></Suspense>;
}
