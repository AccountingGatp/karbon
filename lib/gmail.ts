import { google } from 'googleapis';
import { cleanCid, usedCids } from './email-html';
import { supabaseAdmin } from './supabase/server';

// gmail.modify = read, send, and change labels. No permanent delete.
export const GMAIL_SCOPES = ['https://www.googleapis.com/auth/gmail.modify', 'openid', 'email', 'profile'];

export function oauthClient() {
  return new google.auth.OAuth2(process.env.GOOGLE_CLIENT_ID, process.env.GOOGLE_CLIENT_SECRET, `${process.env.APP_URL}/api/gmail/callback`);
}

// A successful authorization-code exchange alone is not enough. Use a separate
// client that has ONLY the refresh token, not the short-lived access token,
// to prove the same refresh path used by background sync will work.
export async function validateMailboxRefreshToken(refreshToken: string) {
  const o = oauthClient();
  o.setCredentials({ refresh_token: refreshToken });
  const { token } = await o.getAccessToken();
  if (!token) throw new Error('Google returned no access token');
  const profile = await google.gmail({ version: 'v1', auth: o }).users.getProfile({ userId: 'me' }, { timeout: 8000, retry: false });
  const email = String(profile.data.emailAddress || '').toLowerCase();
  if (!email) throw new Error('Google returned no mailbox address');
  return email;
}

export type MailboxCredential = { refresh_token: string; updated_at: string };

// Fetch the credential and its revision together. A separate revision read can
// describe a different token when an administrator reconnects during a sync.
export async function readMailboxCredential(mailboxId: string, db = supabaseAdmin()): Promise<MailboxCredential | null> {
  const { data, error } = await db.from('mailbox_tokens').select('refresh_token,updated_at').eq('mailbox_id', mailboxId).maybeSingle();
  if (error) throw new Error('Unable to read mailbox authorization');
  return data;
}

export async function gmailFor(mailboxId: string, snapshot?: MailboxCredential | null) {
  const credential = snapshot === undefined ? await readMailboxCredential(mailboxId) : snapshot;
  if (!credential?.refresh_token) throw new Error('Mailbox is not connected');
  const o = oauthClient();
  o.setCredentials({ refresh_token: credential.refresh_token });
  return google.gmail({ version: 'v1', auth: o });
}

export const hdr = (m: any, name: string): string =>
  m.payload?.headers?.find((h: any) => h.name?.toLowerCase() === name.toLowerCase())?.value || '';

export function parseAddr(s: string) {
  const m = s.match(/^\s*"?([^"<]*?)"?\s*<([^>]+)>/);
  if (m) return { name: m[1].trim() || m[2].trim(), email: m[2].trim().toLowerCase() };
  const e = s.trim().toLowerCase();
  return { name: e, email: e };
}

export function parseList(s: string): string[] {
  if (!s) return [];
  return s.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/).map(x => parseAddr(x).email).filter(Boolean);
}

const dec = (d?: string | null) => (d ? Buffer.from(d.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8') : '');

type Body = { text: string; html: string; att: any[] };
// The text, HTML and files of an email. An image the HTML shows (by its Content-ID) is
// marked `inline`, so a signature logo is not listed as an attachment.
export function walk(p: any): Body {
  const out = parts(p);
  const shown = usedCids(out.html);
  out.att.forEach(a => { if (a.cid && shown.includes(a.cid)) a.inline = true; });
  return out;
}
function parts(p: any, out: Body = { text: '', html: '', att: [] }): Body {
  if (!p) return out;
  const cid = cleanCid(p.headers?.find((h: any) => h.name?.toLowerCase() === 'content-id')?.value);
  const image = /^image\//i.test(p.mimeType || '');
  if (p.body?.attachmentId && (p.filename || (cid && image))) {
    out.att.push({ name: p.filename || 'image.' + String(p.mimeType).split('/')[1].replace(/\W.*/, ''), id: p.body.attachmentId, size: p.body.size || 0, type: p.mimeType, ...(cid ? { cid } : {}) });
  }
  else if (p.mimeType === 'text/plain' && !out.text) out.text = dec(p.body?.data);
  else if (p.mimeType === 'text/html' && !out.html) out.html = dec(p.body?.data);
  (p.parts || []).forEach((x: any) => parts(x, out));
  return out;
}

export const htmlToText = (h: string) =>
  (h || '')
    .replace(/<(style|script)[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<(div|p|tr|li|h\d)[\s>]/gi, m => '\n' + m)
    .replace(/<\/(p|div|tr|h\d|li)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&#39;/g, "'").replace(/&quot;/g, '"')
    .replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
