import { supabaseAdmin } from './supabase/server';
import { gmailFor } from './gmail';
import { missingColumn, refreshThread } from './sync';

const enc = (s: string) => (/^[\x20-\x7E]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s).toString('base64')}?=`);

type Opts = {
  to: string[]; cc?: string[]; text: string; mode: 'reply' | 'all' | 'fwd'; userId?: string; existingId?: string;
  fromMailboxId?: string | null;  // reply from another connected ID (e.g. nikhar@ instead of accounting@)
  ccShared?: boolean;              // keep the conversation's own mailbox in Cc so the client's answer comes back to it
};

// Which mailbox sends: the chosen one, the one a scheduled email was saved with, or the conversation's own.
async function senderFor(db: any, th: any, o: Opts) {
  let id = o.fromMailboxId || null;
  if (!id && o.existingId) {
    const { data, error } = await db.from('messages').select('send_mailbox_id').eq('id', o.existingId).maybeSingle();
    if (!error) id = data?.send_mailbox_id || null;
  }
  if (!id || id === th.mailbox_id) return th.mailboxes;
  const { data: mb } = await db.from('mailboxes').select('*').eq('id', id).maybeSingle();
  if (!mb) throw new Error('That email ID is no longer connected. Pick another in From.');
  return mb;
}

// Insert or update a message row; works before and after the 20261217180000 migration.
async function saveRow(db: any, row: any, existingId?: string) {
  const run = (r: any) => (existingId ? db.from('messages').update(r).eq('id', existingId) : db.from('messages').insert(r));
  let { error } = await run(row);
  if (error && missingColumn(error)) { const { send_mailbox_id, ...rest } = row; ({ error } = await run(rest)); }
  if (error) throw error;
}

export const withShared = (cc: string[], to: string[], shared: string, from: string) => {
  const has = (e: string) => [...to, ...cc].some(x => x.toLowerCase() === e.toLowerCase());
  return shared && shared.toLowerCase() !== from.toLowerCase() && !has(shared) ? [...cc, shared] : cc;
};

// Sends an email through the connected Gmail mailbox and records it on the thread.
export async function deliver(threadId: string, o: Opts) {
  const db = supabaseAdmin();
  const { data: th, error } = await db.from('threads').select('*, mailboxes(*)').eq('id', threadId).single();
  if (error || !th) throw new Error('Conversation not found');
  const mb = await senderFor(db, th, o);
  const own = mb.id === th.mailbox_id;
  const { data: ms } = await db.from('messages').select('*').eq('thread_id', threadId).eq('status', 'sent').order('sent_at');
  const last = ms?.[ms.length - 1];
  const chain = (ms || []).map((x: any) => x.rfc_message_id).filter(Boolean).slice(-10);
  const parent = chain[chain.length - 1];
  const cc = !own && o.ccShared ? withShared(o.cc || [], o.to, th.mailboxes.email, mb.email) : (o.cc || []);
  const base = (th.subject || '').replace(/^((re|fwd?):\s*)+/i, '');
  const subject = o.mode === 'fwd' ? `Fwd: ${base}` : `Re: ${base}`;

  let text = o.text;
  if (o.mode === 'fwd' && last) {
    text += `\n\n---------- Forwarded message ---------\nFrom: ${last.from_name} <${last.from_email}>\nDate: ${new Date(last.sent_at).toUTCString()}\nSubject: ${th.subject}\n\n${last.body_text || ''}`;
  }

  const head = [
    `From: ${enc(mb.display_name || mb.email)} <${mb.email}>`,
    `To: ${o.to.join(', ')}`,
    ...(cc.length ? [`Cc: ${cc.join(', ')}`] : []),
    `Subject: ${enc(subject)}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: base64'
  ];
  if (o.mode !== 'fwd' && parent) head.push(`In-Reply-To: ${parent}`, `References: ${chain.join(' ')}`);
  const bodyB64 = Buffer.from(text, 'utf8').toString('base64').replace(/(.{76})/g, '$1\r\n');
  const raw = Buffer.from(head.join('\r\n') + '\r\n\r\n' + bodyB64).toString('base64url');

  const gmail = await gmailFor(mb.id);
  // Another account cannot add to this mailbox's Gmail thread; the headers above keep it threaded for the client.
  const r = await gmail.users.messages.send({ userId: 'me', requestBody: { raw, threadId: o.mode === 'fwd' || !own ? undefined : th.gmail_thread_id } });
  // Remember the Message-ID Gmail gave it, so the next reply threads under it and copies are not shown twice.
  let rfc: string | null = null;
  try {
    const meta = await gmail.users.messages.get({ userId: 'me', id: r.data.id, format: 'metadata', metadataHeaders: ['Message-ID'] });
    rfc = (meta.data.payload?.headers || []).find((h: any) => h.name.toLowerCase() === 'message-id')?.value || null;
  } catch { /* not essential */ }

  const row = {
    thread_id: threadId, gmail_message_id: r.data.id, from_name: mb.display_name || mb.email, from_email: mb.email,
    to_emails: o.to, cc_emails: cc, sent_at: new Date().toISOString(), body_text: text,
    snippet: o.text.slice(0, 200), is_outbound: true, status: 'sent', mode: o.mode, rfc_message_id: rfc,
    send_mailbox_id: mb.id
  };
  await saveRow(db, o.existingId ? row : { ...row, created_by: o.userId || null }, o.existingId);

  const upd: any = { draft: '' };
  if (th.folder === 'scheduled') upd.folder = 'cleared';
  if ((th.labels || []).includes('Needs reply')) upd.labels = th.labels.filter((l: string) => l !== 'Needs reply');
  await db.from('threads').update(upd).eq('id', threadId);
  await refreshThread(db, threadId);
  if (th.client_id) await db.from('activity').insert({ client_id: th.client_id, thread_id: threadId, actor: o.userId || null, text: `Email sent from ${mb.email}: ${th.subject}` });
  return r.data.id;
}

export async function schedule(threadId: string, o: Opts & { at: string }) {
  const db = supabaseAdmin();
  const { data: th } = await db.from('threads').select('*, mailboxes(*)').eq('id', threadId).single();
  if (!th) throw new Error('Conversation not found');
  const mb = await senderFor(db, th, o);
  const cc = mb.id !== th.mailbox_id && o.ccShared ? withShared(o.cc || [], o.to, th.mailboxes.email, mb.email) : (o.cc || []);
  await saveRow(db, {
    thread_id: threadId, from_name: mb.display_name || mb.email, from_email: mb.email,
    to_emails: o.to, cc_emails: cc, sent_at: o.at, body_text: o.text, snippet: o.text.slice(0, 200),
    is_outbound: true, status: 'scheduled', mode: o.mode, created_by: o.userId || null, send_mailbox_id: mb.id
  });
  await db.from('threads').update({ folder: 'scheduled', draft: '' }).eq('id', threadId);
}
