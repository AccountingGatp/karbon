const P: Record<string, string> = {
  refresh: '<path d="M20 7v5h-5M4 17v-5h5"/><path d="M6.1 7a7 7 0 0111.8-1L20 9M4 15l2.1 3A7 7 0 0018 17"/>',
  inbox: '<path d="M3 13h5l2 3h4l2-3h5"/><path d="M5 5h14l2 8v6H3v-6z"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  down: '<path d="M12 5v14M6 13l6 6 6-6"/>',
  cal: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/>',
  send: '<path d="M4 12l16-8-6 16-3-7z"/>',
  rall: '<path d="M8 8L3 13l5 5"/><path d="M13 8l-5 5 5 5"/><path d="M8 13h7a6 6 0 016 6"/>',
  bell: '<path d="M6 16v-5a6 6 0 0112 0v5l2 2H4z"/><path d="M10 20a2 2 0 004 0"/>',
  book: '<path d="M6 3h12v18l-6-4-6 4z"/>',
  todo: '<rect x="3" y="3" width="18" height="18" rx="3"/><path d="M8 12l3 3 5-6"/>',
  more: '<circle cx="5" cy="12" r="1.3"/><circle cx="12" cy="12" r="1.3"/><circle cx="19" cy="12" r="1.3"/>',
  up: '<path d="M6 15l6-6 6 6"/>',
  check: '<path d="M5 12l5 5 9-10"/>',
  file: '<path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4"/>',
  clip: '<path d="M20 11l-8 8a5 5 0 01-7-7l8-8a3.5 3.5 0 015 5l-8 8a2 2 0 01-3-3l7-7"/>',
  spark: '<path d="M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8z"/>',
  reply: '<path d="M10 8L4 13l6 5"/><path d="M4 13h10a6 6 0 016 6"/>',
  fwd: '<path d="M14 8l6 5-6 5"/><path d="M20 13H10a6 6 0 00-6 6"/>',
  brief: '<rect x="3" y="7" width="18" height="13" rx="2"/><path d="M9 7V4h6v3"/>',
  note: '<path d="M4 5h16v11H9l-5 4z"/>',
  mail: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 7l9 6 9-6"/>',
  user: '<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0116 0"/>',
  users: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0113 0M16 4.5a3.5 3.5 0 010 7M21.5 20a6.5 6.5 0 00-4-6"/>',
  panel: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M9 4v16"/>',
  out: '<path d="M9 4H5v16h4"/><path d="M14 8l4 4-4 4M18 12H9"/>',
  menu: '<path d="M4 6h16M4 12h16M4 18h16"/>',
  search: '<circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1L7 17M17 7l2.1-2.1"/>'
};

export function Ic({ k }: { k: string }) {
  return <svg className="i" viewBox="0 0 24 24" aria-hidden="true" dangerouslySetInnerHTML={{ __html: P[k] || '' }} />;
}

const COL = ['#1240e0', '#b4237a', '#0f7b6c', '#c2410c', '#6d28d9', '#0e7490'];
export function Av({ name, square }: { name: string; square?: boolean }) {
  const n = name || '?';
  const c = COL[[...n].reduce((s, ch) => s + ch.charCodeAt(0), 0) % COL.length];
  return <span className={'av2' + (square ? ' sq' : '')} style={{ background: c }}>{n[0].toUpperCase()}</span>;
}

export function LabelChip({ l, onRemove }: { l: string; onRemove?: () => void }) {
  const cls = l === 'High priority' ? 'hp' : l === 'Needs reply' ? 'nr' : '';
  return (
    <span className={'chip ' + cls}><Ic k="spark" />{l}
      {onRemove && <button className="x" onClick={onRemove} aria-label={`Remove label ${l}`}>×</button>}
    </span>
  );
}

export const fut = (ts: string | number) =>
  new Date(ts).toLocaleString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });

export const rel = (ts: string | number) => {
  const s = (Date.now() - new Date(ts).getTime()) / 1e3;
  if (s < 0) return fut(ts);
  if (s < 60) return 'Just now';
  const m = Math.floor(s / 60); if (m < 60) return m + (m === 1 ? ' minute ago' : ' minutes ago');
  const h = Math.floor(m / 60); if (h < 24) return h + (h === 1 ? ' hour ago' : ' hours ago');
  const d = Math.floor(h / 24); return d < 7 ? d + (d === 1 ? ' day ago' : ' days ago') : new Date(ts).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
};

export const today = (add = 0) => {
  const d = new Date(); d.setDate(d.getDate() + add);
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
};
