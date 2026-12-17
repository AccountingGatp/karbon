'use client';
import Link from 'next/link';
import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { sb } from '@/lib/supabase/client';
import { FOLDERS } from '@/lib/templates';
import { APP_NAME } from '@/lib/brand';
import { Av, Ic } from './icons';
import Mark from './Mark';

type Ctx = { me: any; people: any[]; counts: any; refreshCounts: () => void; toast: (t: string) => void; q: string };
const AppCtx = createContext<Ctx>({ me: null, people: [], counts: {}, refreshCounts: () => {}, toast: () => {}, q: '' });
export const useApp = () => useContext(AppCtx);

const TITLES: [string, string][] = [['/week', 'My week'], ['/work', 'Work'], ['/contacts', 'Contacts'], ['/settings', 'Settings']];

export default function Shell({ children }: { children: React.ReactNode }) {
  const path = usePathname();
  const sp = useSearchParams();
  const router = useRouter();
  const [me, setMe] = useState<any>(null);
  const [people, setPeople] = useState<any[]>([]);
  const [counts, setCounts] = useState<any>({});
  const [msg, setMsg] = useState('');
  const [q, setQ] = useState('');
  const [collapsed, setCollapsed] = useState(false);
  const [mobOpen, setMobOpen] = useState(false);
  const search = useRef<HTMLInputElement>(null);

  const refreshCounts = useCallback(async () => {
    const { data } = await sb().rpc('folder_counts');
    if (data) setCounts(data);
  }, []);

  useEffect(() => {
    (async () => {
      const { data: { user } } = await sb().auth.getUser();
      if (!user) return router.replace('/login');
      const { data: ps } = await sb().from('profiles').select('*').order('full_name');
      setPeople(ps || []);
      setMe((ps || []).find((p: any) => p.id === user.id) || null);
    })();
    refreshCounts();
    const ch = sb().channel('counts').on('postgres_changes', { event: '*', schema: 'public', table: 'threads' }, () => refreshCounts()).subscribe();
    const iv = setInterval(refreshCounts, 60000);
    return () => { sb().removeChannel(ch); clearInterval(iv); };
  }, [refreshCounts, router]);

  // Remember the collapsed sidebar; Ctrl/Cmd + K focuses search.
  useEffect(() => { try { setCollapsed(localStorage.getItem('kb-side') === '1'); } catch { /* storage unavailable */ } }, []);
  useEffect(() => {
    const h = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); search.current?.focus(); }
    };
    window.addEventListener('keydown', h);
    return () => window.removeEventListener('keydown', h);
  }, []);
  const f = sp.get('f') || 'inbox';
  const contactTab = sp.get('t') || 'my';
  const contactViews = [['my','My contacts'],['people','People'],['orgs','Organizations'],['groups','Client groups'],['segments','Segments']];
  const onContacts = path.startsWith('/contacts');
  useEffect(() => { setMobOpen(false); }, [path, f, contactTab]);

  const toggle = () => setCollapsed(c => { try { localStorage.setItem('kb-side', c ? '0' : '1'); } catch { /* ignore */ } return !c; });
  const toast = (t: string) => { setMsg(t); setTimeout(() => setMsg(''), 2800); };
  const signOut = async () => { await sb().auth.signOut(); router.replace('/login'); };

  const onTriage = path.startsWith('/triage');
  const title = onTriage ? FOLDERS[f] || 'Triage' : onContacts ? contactViews.find(([k])=>k===contactTab)?.[1] || 'Contacts' : TITLES.find(([p]) => path.startsWith(p))?.[1] || '';
  const nb = (href: string, label: string, on: boolean, ct?: any, sub?: boolean, icon?: string) => (
    <Link key={href} href={href} title={label} className={'navlink ' + (sub ? 'sub ' : '') + (on ? 'on' : '')}>
      <span className="l">{icon && <Ic k={icon} />}<span className="lbl">{label}</span></span>
      {ct !== undefined && ct !== null && ct !== '' && <span className={sub ? 'mu sm cnt' : 'ct cnt'}>{ct}</span>}
    </Link>
  );

  return (
    <AppCtx.Provider value={{ me, people, counts, refreshCounts, toast, q }}>
      <div className={'shell' + (collapsed ? ' col' : '') + (mobOpen ? ' mob' : '')}>
        <aside className="side">
          <div className="sb-top">
            <Link href="/triage" className="sb-brand" aria-label={APP_NAME}><Mark size={28} /><span>{APP_NAME}</span></Link>
            <button className="sb-ic deskonly" onClick={toggle} title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'} aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}><Ic k="panel" /></button>
          </div>
          <nav className="sb-nav" aria-label="Main">
            {nb('/triage?f=inbox', 'Triage', onTriage && f === 'inbox', counts.inbox || '', false, 'inbox')}
            {['later', 'low', 'scheduled', 'sent', 'cleared', 'drafts'].map(k =>
              nb(`/triage?f=${k}`, FOLDERS[k], onTriage && f === k, ['later', 'scheduled', 'drafts'].includes(k) ? counts[k] ?? 0 : '', true))}
            <div className="sb-gap" />
            {nb('/week', 'My week', path.startsWith('/week'), '', false, 'cal')}
            {nb('/work', 'Work', path.startsWith('/work'), '', false, 'brief')}
            {nb('/contacts?t=my', 'Contacts', onContacts && collapsed, '', false, 'users')}
            {onContacts && !collapsed && contactViews.map(([k,label])=>nb(k==='my'?'/contacts':'/contacts?t='+k,label,contactTab===k,'',true))}
            {nb('/settings', 'Settings', path.startsWith('/settings'), '', false, 'gear')}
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
          <main className={onTriage ? 'full' : ''}>{me ? children : <div className="loading">Loading…</div>}</main>
        </section>
      </div>
      <div id="toast" className={msg ? 'on' : ''} role="status">{msg}</div>
    </AppCtx.Provider>
  );
}
