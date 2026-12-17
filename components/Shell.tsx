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
};
const AppCtx = createContext<Ctx>({
  me: null, people: [], counts: {}, refreshCounts: () => {}, toast: () => {}, q: '',
  mailboxes: [], mailboxClients: [], mailboxesReady: false, reloadMailboxes: async () => {}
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
  const reloadMailboxes = useCallback(async () => {
    const { data } = await sb().from('mailboxes').select('*').order('position').order('email');
    const list = data || [];
    const ids = Array.from(new Set(list.map((m: any) => m.client_id).filter(Boolean)));
    const { data: cs } = ids.length ? await sb().from('clients').select('id,name').in('id', ids).order('name') : { data: [] };
    setMailboxes(list);
    setMailboxClients(cs || []);
    setMailboxesReady(true);
  }, []);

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
  const contactTab = sp.get('t') || 'my';
  const contactViews = [['my', 'My contacts'], ['people', 'People'], ['orgs', 'Organizations'], ['groups', 'Client groups'], ['segments', 'Segments']];
  const onContacts = path.startsWith('/contacts');
  const onTriage = path.startsWith('/triage');
  useEffect(() => { setMobOpen(false); }, [path, f, g, mb, contactTab]);

  const toggle = () => setCollapsed(c => { try { localStorage.setItem('kb-side', c ? '0' : '1'); } catch { /* ignore */ } return !c; });
  const toggleGroup = (id: string) => setOpen(o => {
    const n = { ...o, [id]: !o[id] };
    try { localStorage.setItem('kb-groups', JSON.stringify(n)); } catch { /* ignore */ }
    return n;
  });
  const signOut = async () => { await sb().auth.signOut(); router.replace('/login'); };

  const enabled = useMemo(() => mailboxes.filter(m => m.sync_enabled !== false), [mailboxes]);
  const mbCount = (id: string) => counts?.mailboxes?.[id]?.inbox ?? '';
  const scopeName = mb ? mbName(enabled.find(m => m.id === mb)) : g ? mailboxClients.find(x => x.id === g)?.name : '';
  const title = onTriage ? (FOLDERS[f] || 'Triage') + (scopeName ? ` · ${scopeName}` : '')
    : onContacts ? contactViews.find(([k]) => k === contactTab)?.[1] || 'Contacts'
    : TITLES.find(([p]) => path.startsWith(p))?.[1] || '';
  const scopeQs = mb ? `&mb=${mb}` : g ? `&cl=${g}` : '';

  const nb = (href: string, label: string, on: boolean, ct?: any, cls = '', icon?: string, key?: string) => (
    <Link key={key || href} href={href} title={label} className={'navlink ' + cls + (on ? ' on' : '')}>
      <span className="l">{icon && <Ic k={icon} />}<span className="lbl">{label}</span></span>
      {ct !== undefined && ct !== null && ct !== '' && <span className={cls ? 'mu sm cnt' : 'ct cnt'}>{ct}</span>}
    </Link>
  );

  // Mailboxes are grouped by the client they are linked to in Contacts.
  const grouped = mailboxClients.map(c => ({ ...c, boxes: enabled.filter(m => m.client_id === c.id) })).filter(c => c.boxes.length);
  const loose = enabled.filter(m => !m.client_id || !mailboxClients.some(c => c.id === m.client_id));
  const showMailboxes = enabled.length > 1 || grouped.length > 0;

  const ctx = useMemo(() => ({ me, people, counts, refreshCounts, toast, q, mailboxes, mailboxClients, mailboxesReady, reloadMailboxes }),
    [me, people, counts, refreshCounts, toast, q, mailboxes, mailboxClients, mailboxesReady, reloadMailboxes]);

  return (
    <AppCtx.Provider value={ctx}>
      <div className={'shell' + (collapsed ? ' col' : '') + (mobOpen ? ' mob' : '')}>
        <aside className="side">
          <div className="sb-top">
            <Link href="/triage" className="sb-brand" aria-label={APP_NAME}><Mark size={28} /><span>{APP_NAME}</span></Link>
            <button className="sb-ic deskonly" onClick={toggle} title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'} aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}><Ic k="panel" /></button>
          </div>
          <nav className="sb-nav" aria-label="Main">
            {nb('/triage?f=inbox', 'Triage', onTriage && f === 'inbox' && !g && !mb, counts.inbox || '', '', 'inbox')}
            {['later', 'low', 'scheduled', 'sent', 'cleared', 'drafts'].map(k =>
              nb(`/triage?f=${k}${scopeQs}`, FOLDERS[k], onTriage && f === k, ['later', 'scheduled', 'drafts'].includes(k) ? counts[k] ?? 0 : '', 'sub'))}

            {showMailboxes && <div className="sb-head">Mailboxes</div>}
            {showMailboxes && grouped.map(gr => {
              const total = gr.boxes.reduce((s: number, m: any) => s + (Number(mbCount(m.id)) || 0), 0);
              const isOpen = open[gr.id] ?? (g === gr.id || gr.boxes.some((m: any) => m.id === mb));
              return (
                <div key={gr.id} className="sb-group">
                  <div className="sb-grow">
                    <button className="sb-caret" onClick={() => toggleGroup(gr.id)} aria-expanded={!!isOpen} aria-label={`${isOpen ? 'Hide' : 'Show'} ${gr.name} mailboxes`}>
                      <svg viewBox="0 0 24 24" className={'i ' + (isOpen ? 'rot' : '')} aria-hidden="true"><path d="M9 6l6 6-6 6" /></svg>
                    </button>
                    {nb(`/triage?f=inbox&cl=${gr.id}`, gr.name, onTriage && g === gr.id && !mb, total || '', 'grp', '', 'g' + gr.id)}
                  </div>
                  {isOpen && gr.boxes.map((m: any) => nb(`/triage?f=inbox&mb=${m.id}`, mbName(m), onTriage && mb === m.id, mbCount(m.id), 'sub box', '', 'm' + m.id))}
                </div>
              );
            })}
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
