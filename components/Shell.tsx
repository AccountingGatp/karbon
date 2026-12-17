'use client';
import Link from 'next/link';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { sb } from '@/lib/supabase/client';
import { FOLDERS } from '@/lib/templates';
import { APP_NAME } from '@/lib/brand';
import { Av, Ic } from './icons';
import Mark from './Mark';

type Ctx = {
  me: any; people: any[]; counts: any; refreshCounts: () => void; toast: (t: string) => void; q: string;
  mailboxes: any[]; mailboxClients: any[]; mailboxesReady: boolean; reloadMailboxes: () => Promise<void>;
  clientGroups: { id: string; name: string; clientIds: string[] }[]; groupsReady: boolean;
};
const AppCtx = createContext<Ctx>({
  me: null, people: [], counts: {}, refreshCounts: () => {}, toast: () => {}, q: '',
  mailboxes: [], mailboxClients: [], mailboxesReady: false, reloadMailboxes: async () => {}, clientGroups: [], groupsReady: false
});
export const useApp = () => useContext(AppCtx);

const TITLES: [string, string][] = [['/week', 'My week'], ['/work', 'Work'], ['/contacts', 'Contacts'], ['/settings', 'Settings']];
const mbName = (m: any) => m?.label || m?.email || '';

export default function Shell({ children }: { children: React.ReactNode }) {
  const path = usePathname();
  const sp = useSearchParams();
  const router = useRouter();
  const [me, setMe] = useState<any>(null);
  const [people, setPeople] = useState<any[]>([]);
  const [counts, setCounts] = useState<any>({});
  const [mailboxes, setMailboxes] = useState<any[]>([]);
  const [mailboxClients, setMailboxClients] = useState<any[]>([]);
  const [mailboxesReady, setMailboxesReady] = useState(false);
  const [clientGroups, setClientGroups] = useState<{ id: string; name: string; clientIds: string[] }[]>([]);
  const [groupsReady, setGroupsReady] = useState(false);
  const [cq, setCq] = useState('');
  const [msg, setMsg] = useState('');
  const [q, setQ] = useState('');
  const [collapsed, setCollapsed] = useState(false);
  const [mobOpen, setMobOpen] = useState(false);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const search = useRef<HTMLInputElement>(null);
  const toastTimer = useRef<any>(null);
  const countTimer = useRef<any>(null);

  // Stable functions: pages depend on these, so they must not change on every render.
  const refreshCounts = useCallback(() => {
    clearTimeout(countTimer.current);
    countTimer.current = setTimeout(async () => {
      const { data } = await sb().rpc('folder_counts');
      if (data) setCounts((old: any) => (JSON.stringify(old) === JSON.stringify(data) ? old : data));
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

  // Client groups from Contacts. A person in a group counts for the client they work at.
  const reloadGroups = useCallback(async () => {
    const [gq, mq] = await Promise.all([
      sb().from('client_groups').select('id,name').order('name'),
      sb().from('client_group_members').select('group_id,client_id,contact_id,contacts(client_id)')
    ]);
    if (gq.error) { setClientGroups([]); setGroupsReady(true); return; }
    const byGroup = new Map<string, Set<string>>((gq.data || []).map((x: any) => [x.id, new Set<string>()]));
    (mq.data || []).forEach((r: any) => {
      const cid = r.client_id || r.contacts?.client_id;
      if (cid && byGroup.has(r.group_id)) byGroup.get(r.group_id)!.add(cid);
    });
    const list = (gq.data || []).map((x: any) => ({ id: x.id, name: x.name, clientIds: Array.from(byGroup.get(x.id) || []) }));
    setClientGroups(old => (JSON.stringify(old) === JSON.stringify(list) ? old : list));
    setGroupsReady(true);
    loadClientNames(Array.from(new Set(list.flatMap(x => x.clientIds))));
  }, [loadClientNames]);

  useEffect(() => {
    reloadGroups();
    const onFocus = () => reloadGroups();
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [reloadGroups]);
  useEffect(() => { if (path.startsWith('/triage')) reloadGroups(); }, [path, reloadGroups]);

  useEffect(() => {
    (async () => {
      const { data: { user } } = await sb().auth.getUser();
      if (!user) return router.replace('/login');
      const { data: ps } = await sb().from('profiles').select('*').order('full_name');
      setPeople(ps || []);
      setMe((ps || []).find((p: any) => p.id === user.id) || null);
    })();
    reloadMailboxes();
    refreshCounts();
    const ch = sb().channel('shell-counts')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'threads' }, () => refreshCounts())
      .subscribe();
    const iv = setInterval(refreshCounts, 60000);
    const onFocus = () => { refreshCounts(); };
    window.addEventListener('focus', onFocus);
    return () => { sb().removeChannel(ch); clearInterval(iv); window.removeEventListener('focus', onFocus); };
  }, [refreshCounts, reloadMailboxes, router]);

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
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, []);

  const f = sp.get('f') || 'inbox';
  const g = sp.get('cl');
  const mb = sp.get('mb');
  const grp = sp.get('grp');
  const contactTab = sp.get('t') || 'my';
  const contactViews = [['my', 'My contacts'], ['people', 'People'], ['orgs', 'Organizations'], ['groups', 'Client groups'], ['segments', 'Segments']];
  const onContacts = path.startsWith('/contacts');
  const onTriage = path.startsWith('/triage');
  useEffect(() => { setMobOpen(false); }, [path, f, g, mb, grp, contactTab]);

  const toggle = () => setCollapsed(c => { try { localStorage.setItem('kb-side', c ? '0' : '1'); } catch { /* ignore */ } return !c; });
  const toggleGroup = (id: string) => setOpen(o => {
    const n = { ...o, [id]: !o[id] };
    try { localStorage.setItem('kb-groups', JSON.stringify(n)); } catch { /* ignore */ }
    return n;
  });
  const signOut = async () => { await sb().auth.signOut(); router.replace('/login'); };

  const enabled = useMemo(() => mailboxes.filter(m => m.sync_enabled !== false), [mailboxes]);
  const mbCount = (id: string) => counts?.mailboxes?.[id]?.inbox ?? '';
  const scopeName = mb ? mbName(enabled.find(m => m.id === mb)) : grp ? clientGroups.find(x => x.id === grp)?.name
    : g === 'none' ? 'Unsorted' : g ? mailboxClients.find(x => x.id === g)?.name : '';
  const title = onTriage ? (FOLDERS[f] || 'Triage') + (scopeName ? ` · ${scopeName}` : '')
    : onContacts ? contactViews.find(([k]) => k === contactTab)?.[1] || 'Contacts'
    : TITLES.find(([p]) => path.startsWith(p))?.[1] || '';
  const scopeQs = mb ? `&mb=${mb}` : grp ? `&grp=${grp}` : g ? `&cl=${g}` : '';

  const nb = (href: string, label: string, on: boolean, ct?: any, cls = '', icon?: string, key?: string) => (
    <Link key={key || href} href={href} title={label} className={'navlink ' + cls + (on ? ' on' : '')}>
      <span className="l">{icon && <Ic k={icon} />}<span className="lbl">{label}</span></span>
      {ct !== undefined && ct !== null && ct !== '' && <span className={cls ? 'mu sm cnt' : 'ct cnt'}>{ct}</span>}
    </Link>
  );

  // Mailboxes are grouped by the client they are linked to in Contacts.
  // Clients in the sidebar: those with their own mailboxes, plus those with mail sorted to them in Triage.
  const clientCounts: Record<string, number> = counts?.clients || {};
  const names = useMemo(() => new Map(mailboxClients.map((c: any) => [c.id, c.name])), [mailboxClients]);
  const grouped = useMemo(() => {
    const ids = new Set<string>([...enabled.map((m: any) => m.client_id).filter(Boolean), ...Object.keys(clientCounts).filter(id => clientCounts[id] > 0)]);
    return Array.from(ids).filter(id => names.has(id))
      .map(id => ({ id, name: names.get(id), count: clientCounts[id] || 0, boxes: enabled.filter((m: any) => m.client_id === id) }))
      .sort((a, b) => (b.count - a.count) || String(a.name).localeCompare(String(b.name)));
  }, [enabled, clientCounts, names]);
  const [showAllClients, setShowAllClients] = useState(false);
  const has = (s: any) => !cq || String(s || '').toLowerCase().includes(cq.trim().toLowerCase());
  const groupRows = useMemo(() => clientGroups.map(gr => ({
    ...gr,
    count: gr.clientIds.reduce((s, id) => s + (clientCounts[id] || 0), 0),
    members: gr.clientIds.filter(id => names.has(id)).map(id => ({ id, name: names.get(id), count: clientCounts[id] || 0 }))
      .sort((a, b) => (b.count - a.count) || String(a.name).localeCompare(String(b.name)))
  })), [clientGroups, clientCounts, names]);
  const shownGroups = groupRows.filter(gr => has(gr.name) || gr.members.some(m => has(m.name)));
  const filteredClients = grouped.filter(c => has(c.name));
  const shownClients = cq || showAllClients || filteredClients.some(c => c.id === g) ? filteredClients : filteredClients.slice(0, 12);
  const needSearch = groupRows.length + grouped.length > 6;
  const loose = enabled.filter((m: any) => !m.client_id || !names.has(m.client_id));
  const showMailboxes = enabled.length > 1 || grouped.length > 0;

  const ctx = useMemo(() => ({ me, people, counts, refreshCounts, toast, q, mailboxes, mailboxClients, mailboxesReady, reloadMailboxes, clientGroups, groupsReady }),
    [me, people, counts, refreshCounts, toast, q, mailboxes, mailboxClients, mailboxesReady, reloadMailboxes, clientGroups, groupsReady]);

  return (
    <AppCtx.Provider value={ctx}>
      <div className={'shell' + (collapsed ? ' col' : '') + (mobOpen ? ' mob' : '')}>
        <aside className="side">
          <div className="sb-top">
            <Link href="/triage" className="sb-brand" aria-label={APP_NAME}><Mark size={28} /><span>{APP_NAME}</span></Link>
            <button className="sb-ic deskonly" onClick={toggle} title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'} aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}><Ic k="panel" /></button>
          </div>
          <nav className="sb-nav" aria-label="Main">
            {nb('/triage?f=inbox', 'Triage', onTriage && f === 'inbox' && !g && !mb && !grp, counts.inbox || '', '', 'inbox')}
            {['later', 'low', 'scheduled', 'sent', 'cleared', 'drafts'].map(k =>
              nb(`/triage?f=${k}${scopeQs}`, FOLDERS[k], onTriage && f === k, ['later', 'scheduled', 'drafts'].includes(k) ? counts[k] ?? 0 : '', 'sub'))}

            {(grouped.length > 0 || groupRows.length > 0) && <div className="sb-head">Clients</div>}
            {needSearch && (
              <div className="sb-search">
                <Ic k="search" />
                <input value={cq} onChange={e => setCq(e.target.value)} placeholder="Find client or group" aria-label="Find client or group" />
                {cq && <button onClick={() => setCq('')} aria-label="Clear search">×</button>}
              </div>
            )}
            <div className="sb-list">
              {shownGroups.length > 0 && <div className="sb-sub">Groups</div>}
              {shownGroups.map(gr => {
                const key = 'grp:' + gr.id;
                const members = has(gr.name) ? gr.members : gr.members.filter(m => has(m.name));
                const isOpen = !!cq || (open[key] ?? (grp === gr.id || gr.members.some(m => m.id === g)));
                return (
                  <div key={key} className="sb-group">
                    <div className="sb-grow">
                      <button className="sb-caret" onClick={() => toggleGroup(key)} aria-expanded={isOpen} aria-label={`${isOpen ? 'Hide' : 'Show'} clients in ${gr.name}`}>
                        <svg viewBox="0 0 24 24" className={'i ' + (isOpen ? 'rot' : '')} aria-hidden="true"><path d="M9 6l6 6-6 6" /></svg>
                      </button>
                      {nb(`/triage?f=inbox&grp=${gr.id}`, gr.name, onTriage && grp === gr.id, gr.count || '', 'grp gname', '', key)}
                    </div>
                    {isOpen && (members.length
                      ? members.map(c => nb(`/triage?f=inbox&cl=${c.id}`, c.name, onTriage && !grp && g === c.id, c.count || '', 'sub box', '', key + c.id))
                      : <div className="sb-none">No clients in this group yet</div>)}
                  </div>
                );
              })}
              {shownGroups.length > 0 && shownClients.length > 0 && <div className="sb-sub">All clients</div>}
              {shownClients.map(gr => {
                const isOpen = gr.boxes.length > 0 && (open[gr.id] ?? (!grp && (g === gr.id || gr.boxes.some((m: any) => m.id === mb))));
                return (
                  <div key={gr.id} className="sb-group">
                    <div className="sb-grow">
                      {gr.boxes.length ? (
                        <button className="sb-caret" onClick={() => toggleGroup(gr.id)} aria-expanded={!!isOpen} aria-label={`${isOpen ? 'Hide' : 'Show'} ${gr.name} email IDs`}>
                          <svg viewBox="0 0 24 24" className={'i ' + (isOpen ? 'rot' : '')} aria-hidden="true"><path d="M9 6l6 6-6 6" /></svg>
                        </button>
                      ) : <span className="sb-caret sb-dot" aria-hidden="true" />}
                      {nb(`/triage?f=inbox&cl=${gr.id}`, gr.name, onTriage && !grp && g === gr.id && !mb, gr.count || '', 'grp', '', 'g' + gr.id)}
                    </div>
                    {isOpen && gr.boxes.map((m: any) => nb(`/triage?f=inbox&mb=${m.id}`, mbName(m), onTriage && mb === m.id, mbCount(m.id), 'sub box', '', 'm' + m.id))}
                  </div>
                );
              })}
              {!cq && filteredClients.length > 12 && !filteredClients.some(c => c.id === g) && (
                <button className="sb-more" onClick={() => setShowAllClients(s => !s)}>{showAllClients ? 'Show fewer clients' : `Show all ${filteredClients.length} clients`}</button>
              )}
              {cq && !shownGroups.length && !shownClients.length && <div className="sb-none">No client or group matches “{cq}”</div>}
            </div>
            {showMailboxes && (grouped.length > 0 || groupRows.length > 0) && nb('/triage?f=inbox&cl=none', 'Unsorted', onTriage && g === 'none', counts.unsorted ?? '', 'grp unsorted', '', 'unsorted')}
            {showMailboxes && loose.length > 0 && <div className="sb-head">Mailboxes</div>}
            {showMailboxes && loose.map(m => nb(`/triage?f=inbox&mb=${m.id}`, mbName(m), onTriage && mb === m.id, mbCount(m.id), 'sub box loose', '', 'm' + m.id))}

            <div className="sb-gap" />
            {nb('/week', 'My week', path.startsWith('/week'), '', '', 'cal')}
            {nb('/work', 'Work', path.startsWith('/work'), '', '', 'brief')}
            {nb('/contacts?t=my', 'Contacts', onContacts && collapsed, '', '', 'users')}
            {onContacts && !collapsed && contactViews.map(([k, label]) => nb(k === 'my' ? '/contacts' : '/contacts?t=' + k, label, contactTab === k, '', 'sub'))}
            {nb('/settings', 'Settings', path.startsWith('/settings'), '', '', 'gear')}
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
              <Link className="sb-ic" href="/work?new=1" title="New work" aria-label="New work"><Ic k="plus" /></Link>
              <Link className="sb-ic" href="/triage?f=inbox" title="Triage" aria-label="Go to Triage"><Ic k="inbox" /></Link>
            </div>
          </div>
          <main className={onTriage ? 'full' : ''}>{me ? children : <div className="sk-page"><div className="sk sk-line w40" /><div className="sk sk-line w70" /><div className="sk sk-block" /></div>}</main>
        </section>
      </div>
      <div id="toast" className={msg ? 'on' : ''} role="status" aria-live="polite">{msg}</div>
    </AppCtx.Provider>
  );
}
