'use client';
import Link from 'next/link';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { sb } from '@/lib/supabase/client';
import { FOLDERS } from '@/lib/templates';
import { APP_NAME } from '@/lib/brand';
import { Av, Ic } from './icons';
import Mark from './Mark';
import { groupMatchesSearch, groupSelection, type TriageGroup } from '@/lib/triage-groups';
import Compose, { type ComposeOpts } from './Compose';

type Ctx = {
  me: any; people: any[]; counts: any; refreshCounts: () => void; toast: (t: string) => void; q: string;
  mailboxes: any[]; mailboxClients: any[]; mailboxesReady: boolean; reloadMailboxes: () => Promise<void>;
  clientGroups: TriageGroup[]; groupsReady: boolean;
  compose: (o?: ComposeOpts) => void; reqCounts: any;
};
const AppCtx = createContext<Ctx>({
  me: null, people: [], counts: {}, refreshCounts: () => {}, toast: () => {}, q: '',
  mailboxes: [], mailboxClients: [], mailboxesReady: false, reloadMailboxes: async () => {}, clientGroups: [], groupsReady: false,
  compose: () => {}, reqCounts: {}
});
export const useApp = () => useContext(AppCtx);

const TITLES: [string, string][] = [['/requests', 'Requests'], ['/help', 'Help'], ['/week', 'My week'], ['/work', 'Work'], ['/contacts', 'Contacts'], ['/settings', 'Settings']];
const mbName = (m: any) => m?.label || m?.email || '';

export default function Shell({ children }: { children: React.ReactNode }) {
  const path = usePathname();
  const sp = useSearchParams();
  const router = useRouter();
  const [me, setMe] = useState<any>(null);
  const [people, setPeople] = useState<any[]>([]);
  const [counts, setCounts] = useState<any>({});
  const [reqCounts, setReqCounts] = useState<any>({});
  const [composeOpts, setComposeOpts] = useState<ComposeOpts | null>(null);
  const compose = useCallback((o?: ComposeOpts) => setComposeOpts(o || {}), []);
  const [mailboxes, setMailboxes] = useState<any[]>([]);
  const [mailboxClients, setMailboxClients] = useState<any[]>([]);
  const [mailboxesReady, setMailboxesReady] = useState(false);
  const [clientGroups, setClientGroups] = useState<TriageGroup[]>([]);
  const [groupsReady, setGroupsReady] = useState(false);
  const [groupsError, setGroupsError] = useState('');
  const [cq, setCq] = useState('');
  const [msg, setMsg] = useState('');
  const [q, setQ] = useState('');
  const [collapsed, setCollapsed] = useState(false);
  const [mobOpen, setMobOpen] = useState(false);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const groupsTimer = useRef<any>(null);
  const search = useRef<HTMLInputElement>(null);
  const toastTimer = useRef<any>(null);
  const countTimer = useRef<any>(null);
  const meRef = useRef<any>(null);
  const peopleRef = useRef<any[]>([]);
  const told = useRef<Set<string>>(new Set());
  const [nudge, setNudge] = useState<null | { id: string; text: string }>(null);
  const nudgeTimer = useRef<any>(null);

  // Stable functions: pages depend on these, so they must not change on every render.
  const refreshCounts = useCallback(() => {
    clearTimeout(countTimer.current);
    countTimer.current = setTimeout(async () => {
      const [{ data }, rc] = await Promise.all([sb().rpc('folder_counts'), sb().rpc('request_counts')]);
      if (data) setCounts((old: any) => (JSON.stringify(old) === JSON.stringify(data) ? old : data));
      if (rc?.data) setReqCounts((old: any) => (JSON.stringify(old) === JSON.stringify(rc.data) ? old : rc.data));
    }, 500);
  }, []);
  const toast = useCallback((t: string) => {
    setMsg(t);
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setMsg(''), 2800);
  }, []);
  const namesFor = useRef<Set<string>>(new Set());
  const loadClientNames = useCallback(async (ids: string[], replace = false) => {
    const need = replace ? ids : ids.filter(id => !namesFor.current.has(id));
    if (!need.length && !replace) return;
    const { data: cs } = need.length ? await sb().from('clients').select('id,name').in('id', need) : { data: [] };
    setMailboxClients(old => {
      const map = new Map((replace ? [] : old).map((c: any) => [c.id, c]));
      (cs || []).forEach((c: any) => map.set(c.id, c));
      namesFor.current = new Set(map.keys());
      return Array.from(map.values());
    });
  }, []);
  const reloadMailboxes = useCallback(async () => {
    const { data } = await sb().from('mailboxes').select('*').order('position').order('email');
    const list = data || [];
    setMailboxes(list);
    await loadClientNames(Array.from(new Set([...list.map((m: any) => m.client_id).filter(Boolean), ...Array.from(namesFor.current)])) as string[], true);
    setMailboxesReady(true);
  }, [loadClientNames]);

  // Fetch direct members and deduplicated conversation counts in one call.
  const groupsRequest = useRef(0);
  const reloadGroups = useCallback(async () => {
    const request = ++groupsRequest.current;
    const { data, error } = await sb().rpc('triage_group_sidebar');
    if (request !== groupsRequest.current) return;
    if (error) { setGroupsError('Could not load groups.'); return; }
    const list: TriageGroup[] = data || [];
    setClientGroups(old => JSON.stringify(old) === JSON.stringify(list) ? old : list);
    setGroupsError('');
    setGroupsReady(true);
  }, []);

  useEffect(() => {
    reloadGroups();
    const onFocus = () => reloadGroups();
    window.addEventListener('focus', onFocus);
    window.addEventListener('kaarbon:groups-changed', onFocus);
    const timer = setInterval(reloadGroups, 60000);
    return () => { clearInterval(timer); window.removeEventListener('focus', onFocus); window.removeEventListener('kaarbon:groups-changed', onFocus); };
  }, [reloadGroups]);
  useEffect(() => { if (path.startsWith('/triage')) reloadGroups(); }, [path, reloadGroups]);

  useEffect(() => {
    (async () => {
      const { data: { user } } = await sb().auth.getUser();
      if (!user) return router.replace('/login');
      const { data: ps } = await sb().from('profiles').select('*').order('full_name');
      setPeople(ps || []); peopleRef.current = ps || [];
      const mine = (ps || []).find((p: any) => p.id === user.id) || null;
      setMe(mine); meRef.current = mine;
    })();
    reloadMailboxes();
    refreshCounts();
    const ch = sb().channel('shell-counts')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'threads' }, (p: any) => {
        refreshCounts();
        // Someone else just assigned an email to me: say so, with a link to it.
        const r = p.new, mine = meRef.current;
        if (r?.id && mine && r.assignee === mine.id && r.assigned_by !== mine.id && r.assigned_at
          && Date.now() - new Date(r.assigned_at).getTime() < 120000 && !told.current.has(r.id + r.assigned_at)) {
          told.current.add(r.id + r.assigned_at);
          const by = r.assigned_by ? peopleRef.current.find((x: any) => x.id === r.assigned_by)?.full_name || 'Someone' : 'Kaarbon';
          setNudge({ id: r.id, text: `${by} assigned you: ${r.subject || '(no subject)'}` });
          clearTimeout(nudgeTimer.current); nudgeTimer.current = setTimeout(() => setNudge(null), 12000);
        } clearTimeout(groupsTimer.current); groupsTimer.current = setTimeout(reloadGroups, 1200);
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'client_requests' }, () => refreshCounts())
      .subscribe();
    const iv = setInterval(refreshCounts, 60000);
    const onFocus = () => { refreshCounts(); };
    window.addEventListener('focus', onFocus);
    return () => { sb().removeChannel(ch); clearInterval(iv); clearTimeout(groupsTimer.current); window.removeEventListener('focus', onFocus); };
  }, [refreshCounts, reloadGroups, reloadMailboxes, router]);

  // Names for clients that get sorted mail.
  const countClientIds = Object.keys(counts?.clients || {}).sort().join(',');
  useEffect(() => { if (countClientIds) loadClientNames(countClientIds.split(',')); }, [countClientIds, loadClientNames]);

  // Remember the collapsed sidebar and open groups; Ctrl/Cmd + K focuses search.
  useEffect(() => {
    try {
      setCollapsed(localStorage.getItem('kb-side') === '1');
      setOpen(JSON.parse(localStorage.getItem('kb-groups') || '{}') || {});
    } catch { /* storage unavailable */ }
  }, []);
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); search.current?.focus(); }
      // "c" writes a new email (not while typing somewhere)
      const t = e.target as HTMLElement;
      if (e.key === 'c' && !e.ctrlKey && !e.metaKey && !e.altKey && !/^(INPUT|TEXTAREA|SELECT)$/.test(t?.tagName) && !t?.isContentEditable && !document.querySelector('.cmpx')) { e.preventDefault(); compose(); }
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, [compose]);

  const f = sp.get('f') || 'inbox';
  const g = sp.get('cl');
  const mb = sp.get('mb');
  const grp = sp.get('grp');
  const member = sp.get('member');
  const asv = sp.get('as');
  const contactTab = sp.get('t') || 'my';
  const contactViews = [['my', 'My contacts'], ['people', 'People'], ['orgs', 'Organizations'], ['groups', 'Client groups'], ['segments', 'Segments']];
  const onContacts = path.startsWith('/contacts');
  const onTriage = path.startsWith('/triage');
  useEffect(() => { setMobOpen(false); }, [path, f, g, mb, grp, member, contactTab, asv]);

  const toggle = () => setCollapsed(c => { try { localStorage.setItem('kb-side', c ? '0' : '1'); } catch { /* ignore */ } return !c; });
  const toggleGroup = (id: string) => setOpen(o => {
    const n = { ...o, [id]: !o[id] };
    try { localStorage.setItem('kb-groups', JSON.stringify(n)); } catch { /* ignore */ }
    return n;
  });
  const signOut = async () => { await sb().auth.signOut(); router.replace('/login'); };

  const enabled = useMemo(() => mailboxes.filter(m => m.sync_enabled !== false), [mailboxes]);
  const chosen = groupSelection(clientGroups, grp, member);
  const scopeName = mb ? mbName(enabled.find(m => m.id === mb)) : grp ? [chosen.group?.name || 'Group', chosen.member?.name].filter(Boolean).join(' · ')
    : g === 'none' ? 'Unsorted' : g ? mailboxClients.find(x => x.id === g)?.name : '';
  const asName = asv === 'me' ? 'Assigned to me' : asv === 'none' ? 'Unassigned' : asv ? 'Assigned to ' + (people.find(p => p.id === asv)?.full_name || 'teammate') : '';
  const title = onTriage ? (asv === 'me' && f === 'inbox' && !scopeName ? 'Assigned to me' : (FOLDERS[f] || 'Triage') + (scopeName ? ` · ${scopeName}` : '') + (asName ? ` · ${asName}` : ''))
    : onContacts ? contactViews.find(([k]) => k === contactTab)?.[1] || 'Contacts'
    : TITLES.find(([p]) => path.startsWith(p))?.[1] || '';
  const scopeQs = (mb ? `&mb=${mb}` : grp ? `&grp=${grp}${member ? '&member=' + member : ''}` : g ? `&cl=${g}` : '') + (asv ? `&as=${asv}` : '');

  const nb = (href: string, label: string, on: boolean, ct?: any, cls = '', icon?: string, key?: string) => (
    <Link key={key || href} href={href} title={label} className={'navlink ' + cls + (on ? ' on' : '')}>
      <span className="l">{icon && <Ic k={icon} />}<span className="lbl">{label}</span></span>
      {ct !== undefined && ct !== null && ct !== '' && <span className={cls ? 'mu sm cnt' : 'ct cnt'}>{ct}</span>}
    </Link>
  );

  const qg = cq.trim().toLowerCase();
  const shownGroups = clientGroups.filter(gr => !qg || gr.name.toLowerCase().includes(qg) || groupMatchesSearch(gr, cq).length > 0);
  const needSearch = Boolean(cq) || clientGroups.length + clientGroups.reduce((n,g) => n + g.members.length,0) > 6;

  const ctx = useMemo(() => ({ me, people, counts, refreshCounts, toast, q, mailboxes, mailboxClients, mailboxesReady, reloadMailboxes, clientGroups, groupsReady, compose, reqCounts }),
    [me, people, counts, refreshCounts, toast, q, mailboxes, mailboxClients, mailboxesReady, reloadMailboxes, clientGroups, groupsReady, compose, reqCounts]);

  return (
    <AppCtx.Provider value={ctx}>
      <div className={'shell' + (collapsed ? ' col' : '') + (mobOpen ? ' mob' : '')}>
        <aside className="side">
          <div className="sb-top">
            <Link href="/triage" className="sb-brand" aria-label={APP_NAME}><Mark size={28} /><span>{APP_NAME}</span></Link>
            <button className="sb-ic deskonly" onClick={toggle} title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'} aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}><Ic k="panel" /></button>
          </div>
          <nav className="sb-nav" aria-label="Main">
            {nb('/triage?f=inbox', 'Triage', onTriage && f === 'inbox' && !g && !mb && !grp && !asv, counts.inbox || '', '', 'inbox')}
            {nb('/triage?f=inbox&as=me', 'Assigned to me', onTriage && f === 'inbox' && asv === 'me' && !g && !mb && !grp, counts.assigned || '', 'sub asgme' + (counts.assigned_unread ? ' hot' : ''), '', 'asgme')}
            {['later', 'low', 'scheduled', 'sent', 'cleared', 'drafts'].map(k =>
              nb(`/triage?f=${k}${scopeQs}`, FOLDERS[k], onTriage && f === k, ['later', 'scheduled', 'drafts'].includes(k) ? counts[k] ?? 0 : '', 'sub'))}

            {(clientGroups.length > 0 || groupsError) && <div className="sb-head">Groups</div>}
            {groupsError && <button className="sb-group-retry" onClick={reloadGroups}>{groupsError} Retry</button>}
            {needSearch && (
              <div className="sb-search">
                <Ic k="search" />
                <input value={cq} onChange={e => setCq(e.target.value)} placeholder="Find person or group" aria-label="Find person or group" />
                {cq && <button onClick={() => setCq('')} aria-label="Clear search">×</button>}
              </div>
            )}
            {clientGroups.length > 0 && <div className="sb-list">
              {shownGroups.map(gr => {
                const key = 'grp:' + gr.id;
                const members = groupMatchesSearch(gr,cq);
                const isOpen = !!qg || (open[key] ?? grp === gr.id);
                return (
                  <div key={key} className="sb-group">
                    <div className="sb-grow">
                      <button className="sb-caret" onClick={() => toggleGroup(key)} aria-expanded={isOpen} aria-label={`${isOpen ? 'Hide' : 'Show'} members in ${gr.name}`}>
                        <svg viewBox="0 0 24 24" className={'i ' + (isOpen ? 'rot' : '')} aria-hidden="true"><path d="M9 6l6 6-6 6" /></svg>
                      </button>
                      {nb(`/triage?f=inbox&grp=${gr.id}`, gr.name, onTriage && grp === gr.id && !member, gr.inbox_count, 'grp gname', '', key)}
                    </div>
                    {isOpen && <div className="sb-members">
                      <div className="sb-members-heading"><span>{gr.members.length} {gr.members.length === 1 ? 'member' : 'members'}</span><Link href={`/contacts?t=groups&g=${gr.id}`} aria-label={`Manage members of ${gr.name}`}>Manage</Link></div>
                      {members.length ? members.map(m => (
                        <Link key={m.id} href={`/triage?f=inbox&grp=${gr.id}&member=${m.id}`}
                          className={'navlink sb-member' + (onTriage && grp === gr.id && member === m.id ? ' on' : '')}
                          title={m.email ? `${m.name} · ${m.email}` : `${m.name} · No email address`}>
                          <Av name={m.name} square={m.kind === 'Organization'}/><span className="sb-member-text"><span className="lbl">{m.name}</span>{!m.email && m.kind === 'Person' && <small>No email</small>}</span><span className="mu sm cnt">{m.inbox_count}</span>
                        </Link>
                      )) : <div className="sb-none">No members yet. <Link href={`/contacts?t=people&assignGroup=${gr.id}`}>Add people</Link></div>}
                    </div>}
                  </div>
                );
              })}
              {qg && !shownGroups.length && <div className="sb-none">No person or group matches “{cq}”</div>}
            </div>}


            <div className="sb-gap" />
            {nb('/requests', 'Requests', path.startsWith('/requests'), (reqCounts.replied || 0) + (reqCounts.no_response || 0) + (reqCounts.failed || 0) || '', reqCounts.failed ? 'hot' : '', 'check')}
            {nb('/week', 'My week', path.startsWith('/week'), '', '', 'cal')}
            {nb('/work', 'Work', path.startsWith('/work'), '', '', 'brief')}
            {nb('/contacts?t=my', 'Contacts', onContacts && collapsed, '', '', 'users')}
            {onContacts && !collapsed && contactViews.map(([k, label]) => nb(k === 'my' ? '/contacts' : '/contacts?t=' + k, label, contactTab === k, '', 'sub'))}
            {nb('/settings', 'Settings', path.startsWith('/settings'), '', '', 'gear')}
            {nb('/help', 'Help', path.startsWith('/help'), '', '', 'spark')}
          </nav>
          <div className="sb-user">
            <Av name={me?.full_name || '?'} />
            <div className="sb-u"><b>{me?.full_name || ''}</b><span>{me?.email || ''}</span></div>
            <button className="sb-ic" onClick={signOut} title="Sign out" aria-label="Sign out"><Ic k="out" /></button>
          </div>
        </aside>
        <div className="sb-scrim" onClick={() => setMobOpen(false)} />

        <section className="pane">
          <div className="ph">
            <button className="sb-ic mobonly" onClick={() => setMobOpen(true)} aria-label="Open menu"><Ic k="menu" /></button>
            <h1>{title}</h1>
            <label className="srch">
              <Ic k="search" />
              <input ref={search} type="search" placeholder="Search emails, contacts and work…" aria-label="Search" value={q} onChange={e => setQ(e.target.value)} />
              <kbd>Ctrl K</kbd>
            </label>
            <div className="ph-r">
              <button className="pri newmail" onClick={() => compose()} title="New email (c)"><Ic k="mail" /><span>New email</span></button>
              <Link className="sb-ic" href="/work?new=1" title="New work" aria-label="New work"><Ic k="plus" /></Link>
              <Link className="sb-ic" href="/triage?f=inbox" title="Triage" aria-label="Go to Triage"><Ic k="inbox" /></Link>
            </div>
          </div>
          <main className={onTriage ? 'full' : ''}>{me ? children : <div className="sk-page"><div className="sk sk-line w40" /><div className="sk sk-line w70" /><div className="sk sk-block" /></div>}</main>
        </section>
      </div>
      <div id="toast" className={msg ? 'on' : ''} role="status" aria-live="polite">{msg}</div>
      {composeOpts && me && (
        <Compose opts={composeOpts} onClose={() => setComposeOpts(null)} me={me} people={people} mailboxes={mailboxes}
          groups={clientGroups.map((g: any) => ({ id: g.id, name: g.name }))} toast={toast} onDone={refreshCounts} />
      )}
      {nudge && (
        <div className="nudge" role="status" aria-live="polite">
          <Ic k="user" /><span>{nudge.text}</span>
          <Link href={`/triage?f=inbox&as=me&id=${nudge.id}`} onClick={() => setNudge(null)}>Open</Link>
          <button onClick={() => setNudge(null)} aria-label="Dismiss">×</button>
        </div>
      )}
    </AppCtx.Provider>
  );
}
