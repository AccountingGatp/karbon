export type Att = { id: string; name: string; size: number; type: string; cid?: string; inline?: boolean };

// Files a person would call an attachment: not the logos and signature images inside the email.
export const realFiles = (list: Att[] | null | undefined): Att[] => (list || []).filter(a => !a.inline);

// Add what a fresh look at the email found, keeping the saved entries (and their ids).
export function addInlineImages(saved: Att[], found: Att[]): Att[] {
  const left = [...found];
  const out = saved.map(a => {
    const i = left.findIndex(b => b.name === a.name && b.size === a.size);
    if (i < 0) return a;
    const [b] = left.splice(i, 1);
    return b.cid ? { ...a, cid: b.cid, ...(b.inline ? { inline: true } : {}) } : a;
  });
  return [...out, ...left.filter(b => b.cid)];
}

// Only harmless types open in the browser. Everything else (an .html or .svg file from a
// stranger could run code as this app) is downloaded instead.
const OPEN = /^(image\/(png|jpe?g|gif|webp|bmp)|application\/pdf|text\/plain)$/i;
export function attachmentHeaders(a: { name: string; type?: string }): Record<string, string> {
  const type = (a.type || '').split(';')[0].trim().toLowerCase();
  const open = OPEN.test(type), svg = type === 'image/svg+xml';
  return {
    'Content-Type': open || svg ? type + (type === 'text/plain' ? '; charset=utf-8' : '') : 'application/octet-stream',
    'Content-Disposition': `${open ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(a.name || 'file').replace(/['()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase())}`,
    'X-Content-Type-Options': 'nosniff',
    ...(svg ? { 'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; sandbox" } : {}),
    'Cache-Control': 'private, max-age=3600'
  };
}

export const fileSize = (n?: number) => (!n ? '' : n < 1024 ? `${n} B` : n < 1048576 ? `${Math.round(n / 1024)} KB` : `${(n / 1048576).toFixed(1)} MB`);
