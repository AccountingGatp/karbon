'use client';
import Link from 'next/link';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { sb } from '@/lib/supabase/client';
import { FOLDERS } from '@/lib/templates';
import { APP_NAME, FIRM_NAME } from '@/lib/brand';
import { Av, Ic } from './icons';
import Mark from './Mark';
import { groupMatchesSearch, groupSelection, type TriageGroup } from '@/lib/triage-groups';
import { arrangeGroups, countText, mailboxNames, openMailbox, sectionOpen } from '@/lib/sidebar';
import Compose, { type ComposeOpts } from './Compose';
import GlobalSearch from './GlobalSearch';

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

const TITLES: [string, string][] = [['/search', 'Search'],['/requests', 'Requests'], ['/help', 'Help'], ['/week', 'My week'], ['/work', 'Work'], ['/contacts', 'Contacts'], ['/archive','Karbon archive'], ['/settings', 'Settings']];
const BOX_FOLDERS = ['later', 'low', 'scheduled', 'sent', 'cleared'];

// A part of the sidebar that opens and closes smoothly. Closed parts cannot be focused.
const Fold = ({ open, id, children }: { open: boolean; id?: string; children: React.ReactNode }) => (
  <div id={id} className={'sb-fold' + (open ? ' open' : '')} aria-hidden={!open}><div>{children}</div></div>
);
const Caret = ({ open, onClick, label, controls }: { open: boolean; onClick: () => void; label: string; controls?: string }) => (
  <button type="button" className="sb-caret" onClick={onClick} aria-expanded={open} aria-controls={controls} aria-label={label} title={label}>
    <svg viewBox="0 0 24 24" className={'i ' + (open ? 'rot' : '')} aria-hidden="true"><path d="M9 6l6 6-6 6" /></svg>
  </button>
);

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
  // null = follow the page: open on its own page, closed everywhere else.
  const [triageChoice, setTriageChoice] = useState<boolean | null>(null);
  const [contactsChoice, setContactsChoice] = useState<boolean | null>(null);
  const [groupsHidden, setGroupsHidden] = useState(false);
  const [openGroup, setOpenGroup] = useState<string | null>(null);   // one group open at a time
  const [pinned, setPinned] = useState<string[]>([]);               // pinned groups, kept in this browser
  const [showQuiet, setShowQuiet] = useState(false);
  const [boxCounts, setBoxCounts] = useState<any>({});
  const boxRef = useRef<string | null>(null);
  const groupList = useRef<HTMLDivElement>(null);
  const groupsTimer = useRef<any>(null);
  const search = useRef<HTMLInputElement>(null);
  const toastTimer = useRef<any>(null);
  const countTimer = useRef<any>(null);
  const meRef = useRef<any>(null);
  const peopleRef = useRef<any[]>([]);
  const told = useRef<Set<string>>(new Set());
  const [nudge, setNudge] = useState<null | { id: string; text: string }>(null);
  const nudgeTimer = useRef<any>(null);

  // Later and Scheduled for the open mailbox (folder_counts has them for all mail only).
  const loadBoxCounts = useCallback(async () => {
    const id = boxRef.current;
    if (!id) return;
    const count = (folder: string) => sb().from('threads').select('id', { count: 'exact', head: true }).eq('mailbox_id', id).eq('folder', folder);
    const [later, scheduled] = await Promise.all([count('later'), count('scheduled')]);
    if (boxRef.current !== id || later.error || scheduled.error) return;
    setBoxCounts((old: any) => (old.id === id && old.later === later.count && old.scheduled === scheduled.count ? old : { id, later: later.count, scheduled: scheduled.count }));
  }, []);
  // Stable functions: pages depend on these, so they must not change on every render.
  const refreshCounts = useCallback(() => {
    clearTimeout(countTimer.current);
    countTimer.current = setTimeout(async () => {
      loadBoxCounts();
      const [{ data }, rc] = await Promise.all([sb().rpc('folder_counts'), sb().rpc('request_counts')]);
      if (data) setCounts((old: any) => (JSON.stringify(old) === JSON.stringify(data) ? old : data));
      if (rc?.data) setReqCounts((old: any) => (JSON.stringify(old) === JSON.stringify(rc.data) ? old : rc.data));
    }, 500);
  }, [loadBoxCounts]);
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
    const { data, error } = await sb().from('mailboxes').select('*').order('position').order('email');
    if (error) return; // a network failure must not empty a working inbox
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

  // Remember the collapsed sidebar and hidden groups; Ctrl/Cmd + K focuses search.
  useEffect(() => {
    try {
      setCollapsed(localStorage.getItem('kb-side') === '1');
      setGroupsHidden(localStorage.getItem('kb-groups-hidden') === '1');
      const pins = JSON.parse(localStorage.getItem('kb-pinned-groups') || '[]');
      if (Array.isArray(pins)) setPinned(pins.filter(x => typeof x === 'string'));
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
  // Moving to or from a page: its section opens, the others close.
  useEffect(() => { setTriageChoice(null); }, [onTriage]);
  useEffect(() => { setContactsChoice(null); }, [onContacts]);
  // The group being viewed is the open one; leaving it closes it.
  useEffect(() => { setOpenGroup(onTriage ? grp : null); }, [onTriage, grp]);
  useEffect(() => {
    boxRef.current = onTriage ? mb : null;
    loadBoxCounts();
  }, [onTriage, mb, loadBoxCounts]);
  useEffect(() => {
    if (!openGroup) return;
    const t = setTimeout(() => {   // after it has opened
      groupList.current?.querySelector('.sb-group.open')?.scrollIntoView({ block: 'nearest' });
    }, 220);
    return () => clearTimeout(t);
  }, [openGroup, groupsReady]);

  const toggle = () => setCollapsed(c => { try { localStorage.setItem('kb-side', c ? '0' : '1'); } catch { /* ignore */ } return !c; });
  const toggleGroupsHidden = () => setGroupsHidden(h => { try { localStorage.setItem('kb-groups-hidden', h ? '0' : '1'); } catch { /* ignore */ } return !h; });
  const togglePin = (id: string) => setPinned(old => {
    const next = old.includes(id) ? old.filter(x => x !== id) : [...old, id];
    try { localStorage.setItem('kb-pinned-groups', JSON.stringify(next)); } catch { /* ignore */ }
    return next;
  });
  const signOut = async () => { await sb().auth.signOut(); router.replace('/login'); };

  const enabled = useMemo(() => mailboxes.filter(m => m.sync_enabled !== false), [mailboxes]);
  const boxNames = useMemo(() => mailboxNames(enabled), [enabled]);
  const triageOpen = sectionOpen(onTriage, triageChoice);
  const contactsOpen = sectionOpen(onContacts, contactsChoice);
  const chosen = groupSelection(clientGroups, grp, member);
  const scopeName = mb ? boxNames[mb] || '' : grp ? [chosen.group?.name || 'Group', chosen.member?.name].filter(Boolean).join(' · ')
    : g === 'none' ? 'Unsorted' : g ? mailboxClients.find(x => x.id === g)?.name : '';
  const asName = asv === 'me' ? 'Assigned to me' : asv === 'none' ? 'Unassigned' : asv ? 'Assigned to ' + (people.find(p => p.id === asv)?.full_name || 'teammate') : '';
  const title = onTriage ? (asv === 'me' && f === 'inbox' && !scopeName ? 'Assigned to me' : (FOLDERS[f] || 'Triage') + (scopeName ? ` · ${scopeName}` : '') + (asName ? ` · ${asName}` : ''))
    : onContacts ? contactViews.find(([k]) => k === contactTab)?.[1] || 'Contacts'
    : TITLES.find(([p]) => path.startsWith(p))?.[1] || '';
  const scopeQs = (mb ? `&mb=${mb}` : grp ? `&grp=${grp}${member ? '&member=' + member : ''}` : g ? `&cl=${g}` : '') + (asv ? `&as=${asv}` : '');

  const nb = (href: string, label: string, on: boolean, ct?: any, cls = '', icon?: string, key?: string, onClick?: () => void) => (
    <Link key={key || href} href={href} title={label} className={'navlink ' + cls + (on ? ' on' : '')} aria-current={on ? 'page' : undefined} onClick={onClick}>
      <span className="l">{icon && <Ic k={icon} />}<span className="lbl">{label}</span></span>
      {ct !== undefined && ct !== null && ct !== '' && <span className="cnt">{typeof ct === 'number' ? countText(ct) : ct}</span>}
    </Link>
  );

  // Triage > mailbox > folders. With one mailbox it stands for all mail; with more,
  // "All mailboxes" comes first and only the chosen one shows its folders.
  const activeBox = onTriage ? openMailbox({ mb, grp }) : 'all';
  const plain = !g && !asv;   // not narrowed to a client or a person
  const boxRows = enabled.length > 1
    ? [{ key: 'all', name: 'All mailboxes', tip: 'All mailboxes', count: counts.inbox, qs: '' },
      ...enabled.map(m => ({ key: m.id, name: boxNames[m.id], tip: m.email, count: counts.mailboxes?.[m.id]?.inbox ?? 0, qs: `&mb=${m.id}` }))]
    : enabled.map(m => ({ key: 'all', name: boxNames[m.id], tip: m.email, count: counts.inbox, qs: '' }));
  const folderCount = (box: string, k: string) => {
    if (!plain || !['later', 'scheduled'].includes(k)) return '';
    return box === 'all' ? counts[k] ?? 0 : boxCounts.id === box ? boxCounts[k] ?? 0 : '';
  };

  const qg = cq.trim().toLowerCase();
  const shownGroups = clientGroups.filter(gr => !qg || gr.name.toLowerCase().includes(qg) || groupMatchesSearch(gr, cq).length > 0);
  const arranged = arrangeGroups(shownGroups, pinned, [openGroup, onTriage ? grp : null]);
  const needSearch = Boolean(cq) || clientGroups.length + clientGroups.reduce((n,g) => n + g.members.length,0) > 6;

  // One group: its row, then (when open) its members and its folders.
  const groupRow = (gr: TriageGroup) => {
    const members = groupMatchesSearch(gr, cq);
    const isOpen = !!qg || openGroup === gr.id;
    const here = onTriage && grp === gr.id;
    const pin = pinned.includes(gr.id);
    return (
      <div key={gr.id} className={'sb-group' + (isOpen ? ' open' : '')}>
        <div className="sb-grow">
          <Caret open={isOpen} onClick={() => setOpenGroup(isOpen ? null : gr.id)} label={`${isOpen ? 'Hide' : 'Show'} members in ${gr.name}`} />
          <Link href={`/triage?f=inbox&grp=${gr.id}`} title={gr.name} onClick={() => setOpenGroup(gr.id)} aria-current={here && !member && f === 'inbox' ? 'page' : undefined}
            className={'navlink mbox gname' + (here && !member && f === 'inbox' ? ' on' : '')}>
            <Av name={gr.name} square /><span className="lbl">{gr.name}</span><span className="cnt">{countText(gr.inbox_count)}</span>
          </Link>
          <button type="button" className={'sb-pin' + (pin ? ' on' : '')} onClick={() => togglePin(gr.id)} aria-pressed={pin} title={pin ? 'Unpin' : 'Pin to top'} aria-label={`${pin ? 'Unpin' : 'Pin'} ${gr.name}`}>
            <svg viewBox="0 0 24 24" className="i" aria-hidden="true"><path d="M12 3.5l2.6 5.4 5.9.8-4.3 4.1 1 5.9L12 16.9l-5.2 2.8 1-5.9L3.5 9.7l5.9-.8z" /></svg>
          </button>
        </div>
        <Fold open={isOpen}>
          <div className="sb-folders sb-gbody">
            <div className="sb-gsub"><span>{gr.members.length === 1 ? '1 member' : `${gr.members.length} members`}</span><Link href={`/contacts?t=groups&g=${gr.id}`} aria-label={`Manage members of ${gr.name}`}>Manage</Link></div>
            {members.length ? members.map(m => (
              <Link key={m.id} href={`/triage?f=inbox&grp=${gr.id}&member=${m.id}`}
                className={'navlink sb-member' + (here && member === m.id && f === 'inbox' ? ' on' : '')} aria-current={here && member === m.id && f === 'inbox' ? 'page' : undefined}
                title={m.email ? `${m.name} · ${m.email}` : `${m.name} · No email address`}>
                <Av name={m.name} square={m.kind === 'Organization'} /><span className="sb-member-text"><span className="lbl">{m.name}</span>{!m.email && m.kind === 'Person' && <small>No email</small>}</span><span className="cnt">{countText(m.inbox_count)}</span>
              </Link>
            )) : <div className="sb-none">No members yet. <Link href={`/contacts?t=people&assignGroup=${gr.id}`}>Add people</Link></div>}
            {here && <>
              <div className="sb-gsub"><span>{chosen.member ? `Folders · ${chosen.member.name}` : 'Folders'}</span></div>
              {BOX_FOLDERS.map(k => nb(`/triage?f=${k}${scopeQs}`, FOLDERS[k], f === k, '', 'fold', '', 'gf-' + k))}
            </>}
          </div>
        </Fold>
      </div>
    );
  };

  const ctx = useMemo(() => ({ me, people, counts, refreshCounts, toast, q, mailboxes, mailboxClients, mailboxesReady, reloadMailboxes, clientGroups, groupsReady, compose, reqCounts }),
    [me, people, counts, refreshCounts, toast, q, mailboxes, mailboxClients, mailboxesReady, reloadMailboxes, clientGroups, groupsReady, compose, reqCounts]);

  return (
    <AppCtx.Provider value={ctx}>
      <div className={'shell' + (collapsed ? ' is-collapsed' : '') + (mobOpen ? ' mob' : '')}>
        <aside className="side">
          <div className="sb-top">
            <Link href="/triage" className="sb-brand" aria-label={`${APP_NAME}, ${FIRM_NAME}`}><Mark size={34} /><span className="sb-names"><b>{APP_NAME}</b><small>{FIRM_NAME}</small></span></Link>
            <button className="sb-ic deskonly" onClick={toggle} aria-expanded={!collapsed} title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'} aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}><Ic k="panel" /></button>
          </div>
          <nav className="sb-nav" aria-label="Main">
            <div className="sb-tree">
            <div className={'sb-sec' + (triageOpen ? ' open' : '')}>
              {nb('/triage?f=inbox', 'Triage', onTriage && (collapsed || !triageOpen), counts.inbox || '', 'sec', 'inbox', 'triage', () => setTriageChoice(null))}
              <Caret open={triageOpen} onClick={() => setTriageChoice(!triageOpen)} controls="sb-triage" label={triageOpen ? 'Hide Triage folders' : 'Show Triage folders'} />
            </div>
            <Fold open={triageOpen} id="sb-triage">
              {boxRows.map(b => (
                <div key={b.key} className="sb-box">
                  <Link href={`/triage?f=inbox${b.qs}`} title={b.tip} aria-current={onTriage && f === 'inbox' && plain && activeBox === b.key ? 'page' : undefined}
                    className={'navlink mbox' + (onTriage && f === 'inbox' && plain && activeBox === b.key ? ' on' : '')}>
                    {b.name === 'All mailboxes' ? <span className="av2 all"><Ic k="mail" /></span> : <Av name={b.name} />}
                    <span className="lbl">{b.name}</span>{b.count !== undefined && <span className="cnt">{countText(b.count)}</span>}
                  </Link>
                  <Fold open={activeBox === b.key}>
                    <div className="sb-folders">
                      {BOX_FOLDERS.map(k => nb(`/triage?f=${k}${activeBox === b.key ? scopeQs : b.qs}`, FOLDERS[k], onTriage && f === k && activeBox === b.key, folderCount(b.key, k), 'fold'))}
                    </div>
                  </Fold>
                </div>
              ))}
              {nb('/triage?f=inbox&as=me', 'Assigned to me', onTriage && f === 'inbox' && asv === 'me' && !g && !mb && !grp, counts.assigned || '', 'sub asgme' + (counts.assigned_unread ? ' hot' : ''), '', 'asgme')}
              {nb('/triage?f=drafts', 'Drafts', onTriage && f === 'drafts', counts.drafts ?? 0, 'sub')}

              {(clientGroups.length > 0 || groupsError) && (
                <div className="sb-ghead">
                  <button type="button" className="sb-head" onClick={toggleGroupsHidden} aria-expanded={!groupsHidden} aria-controls="sb-groups">
                    <svg viewBox="0 0 24 24" className={'i ' + (groupsHidden ? '' : 'rot')} aria-hidden="true"><path d="M9 6l6 6-6 6" /></svg>
                    <span>Groups</span>{clientGroups.length > 0 && <span className="cnt">{clientGroups.length}</span>}
                  </button>
                  <Link href="/contacts?t=groups" className="sb-gadd" title="Add or edit groups" aria-label="Add or edit groups"><Ic k="plus" /></Link>
                </div>
              )}
              <Fold open={!groupsHidden} id="sb-groups">
                {groupsError && <button className="sb-group-retry" onClick={reloadGroups}>{groupsError} Retry</button>}
                {needSearch && (
                  <div className="sb-search">
                    <Ic k="search" />
                    <input value={cq} onChange={e => setCq(e.target.value)} placeholder="Find person or group" aria-label="Find person or group" />
                    {cq && <button onClick={() => setCq('')} aria-label="Clear search">×</button>}
                  </div>
                )}
                {clientGroups.length > 0 && <div className="sb-list" ref={groupList}>
                  {(qg || showQuiet ? [...arranged.main, ...arranged.quiet] : arranged.main).map(groupRow)}
                  {!qg && arranged.quiet.length > 0 && (
                    <button type="button" className="sb-quiet" onClick={() => setShowQuiet(x => !x)} aria-expanded={showQuiet}>
                      {showQuiet ? 'Hide groups with no mail' : `Show ${arranged.quiet.length} ${arranged.quiet.length === 1 ? 'group' : 'groups'} with no mail`}
                    </button>
                  )}
                  {qg && !shownGroups.length && <div className="sb-none">No person or group matches “{cq}”</div>}
                </div>}
              </Fold>
            </Fold>

            </div>
            <div className="sb-pages">
            {nb('/requests', 'Requests', path.startsWith('/requests'), (reqCounts.replied || 0) + (reqCounts.no_response || 0) + (reqCounts.failed || 0) || '', reqCounts.failed ? 'hot' : '', 'check')}
            {nb('/week', 'My week', path.startsWith('/week'), '', '', 'cal')}
            {nb('/work', 'Work', path.startsWith('/work'), '', '', 'brief')}
            <div className={'sb-sec' + (contactsOpen ? ' open' : '')}>
              {nb('/contacts', 'Contacts', onContacts && (collapsed || !contactsOpen), '', 'sec', 'users', 'contacts', () => setContactsChoice(null))}
              <Caret open={contactsOpen} onClick={() => setContactsChoice(!contactsOpen)} controls="sb-contacts" label={contactsOpen ? 'Hide Contacts views' : 'Show Contacts views'} />
            </div>
            <Fold open={contactsOpen} id="sb-contacts">
              <div className="sb-folders">{contactViews.map(([k, label]) => nb(k === 'my' ? '/contacts' : '/contacts?t=' + k, label, onContacts && contactTab === k, '', 'fold', '', 'c-' + k))}</div>
            </Fold>
            {(me?.role === 'admin' || me?.role === 'partner') && nb('/archive', 'Karbon archive', path.startsWith('/archive'), '', '', 'brief')}
            {nb('/settings', 'Settings', path.startsWith('/settings'), '', '', 'gear')}
            {nb('/help', 'Help', path.startsWith('/help'), '', '', 'spark')}
            </div>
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
            <button className="sb-ic mobonly" onClick={() => setMobOpen(v=>!v)} aria-expanded={mobOpen} aria-label={mobOpen ? "Close menu" : "Open menu"}><Ic k="menu" /></button>
            <h1>{title}</h1>
            <GlobalSearch value={q} onChange={setQ} inputRef={search} mailboxIds={enabled.map(m=>m.id)} ready={Boolean(me) && mailboxesReady}/>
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

