import { google } from 'googleapis';
import { supabaseAdmin } from './supabase/server';

// gmail.modify = read, send, and change labels. No permanent delete.
export const GMAIL_SCOPES = ['https://www.googleapis.com/auth/gmail.modify', 'openid', 'email', 'profile'];

export function oauthClient() {
  return new google.auth.OAuth2(process.env.GOOGLE_CLIENT_ID, process.env.GOOGLE_CLIENT_SECRET, `${process.env.APP_URL}/api/gmail/callback`);
}

export async function gmailFor(mailboxId: string) {
  const { data, error } = await supabaseAdmin().from('mailbox_tokens').select('refresh_token').eq('mailbox_id', mailboxId).single();
  if (error || !data) throw new Error('Mailbox is not connected');
  const o = oauthClient();
  o.setCredentials({ refresh_token: data.refresh_token });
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

export function walk(p: any, out: { text: string; html: string; att: any[] } = { text: '', html: '', att: [] }) {
  if (!p) return out;
  if (p.filename && p.body?.attachmentId) out.att.push({ name: p.filename, id: p.body.attachmentId, size: p.body.size || 0, type: p.mimeType });
  else if (p.mimeType === 'text/plain' && !out.text) out.text = dec(p.body?.data);
  else if (p.mimeType === 'text/html' && !out.html) out.html = dec(p.body?.data);
  (p.parts || []).forEach((x: any) => walk(x, out));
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
