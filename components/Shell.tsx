'use client';
import Link from 'next/link';
import { createContext, useCallback, useContext, useEffect, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { sb } from '@/lib/supabase/client';
import { FOLDERS } from '@/lib/templates';
import { APP_NAME } from '@/lib/brand';
import { Ic } from './icons';

type Ctx = { me: any; people: any[]; counts: any; refreshCounts: () => void; toast: (t: string) => void; q: string };
const AppCtx = createContext<Ctx>({ me: null, people: [], counts: {}, refreshCounts: () => {}, toast: () => {}, q: '' });
export const useApp = () => useContext(AppCtx);

export default function Shell({ children }: { children: React.ReactNode }) {
  const path = usePathname();
  const sp = useSearchParams();
  const router = useRouter();
  const [me, setMe] = useState<any>(null);
  const [people, setPeople] = useState<any[]>([]);
  const [counts, setCounts] = useState<any>({});
  const [msg, setMsg] = useState('');
  const [q, setQ] = useState('');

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

  const toast = (t: string) => { setMsg(t); setTimeout(() => setMsg(''), 2800); };
  const signOut = async () => { await sb().auth.signOut(); router.replace('/login'); };
  const f = sp.get('f') || 'inbox';
  const onTriage = path.startsWith('/triage');
  const nb = (href: string, label: string, on: boolean, ct?: any, sub?: boolean, icon?: string) => (
    <Link key={href} href={href} className={'navlink ' + (sub ? 'sub ' : '') + (on ? 'on' : '')}>
      <span className="l">{icon && <Ic k={icon} />}{label}</span>
      {ct !== undefined && ct !== null && ct !== '' && <span className={sub ? 'mu sm' : 'ct'}>{ct}</span>}
    </Link>
  );

  return (
    <AppCtx.Provider value={{ me, people, counts, refreshCounts, toast, q }}>
      <header>
        <Link href="/triage" className="brand">{APP_NAME}</Link>
        <input type="search" placeholder="Search emails, contacts and work" aria-label="Search" value={q} onChange={e => setQ(e.target.value)} />
        <span className="who-me">{me?.full_name || ''}</span>
        <button className="lnk" onClick={signOut}>Sign out</button>
      </header>
      <div className="app">
        <nav>
          {nb('/triage?f=inbox', 'Triage', onTriage && f === 'inbox', counts.inbox || '', false, 'inbox')}
          {['later', 'low', 'scheduled', 'sent', 'cleared', 'drafts'].map(k =>
            nb(`/triage?f=${k}`, FOLDERS[k], onTriage && f === k, ['later', 'scheduled', 'drafts'].includes(k) ? counts[k] ?? 0 : '', true))}
          {nb('/week', 'My week', path.startsWith('/week'), '', false, 'cal')}
          {nb('/work', 'Work', path.startsWith('/work'), '', false, 'brief')}
          {nb('/contacts', 'Contacts', path.startsWith('/contacts'), '', false, 'users')}
          {nb('/settings', 'Settings', path.startsWith('/settings'), '', false, 'gear')}
        </nav>
        <main className={onTriage ? 'full' : ''}>{me ? children : <div className="loading">Loading…</div>}</main>
      </div>
      <div id="toast" className={msg ? 'on' : ''} role="status">{msg}</div>
    </AppCtx.Provider>
  );
}
