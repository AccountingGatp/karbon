import { supabaseAdmin } from './supabase/server';
import { gmailFor } from './gmail';
import { refreshThread } from './sync';

const enc = (s: string) => (/^[\x20-\x7E]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s).toString('base64')}?=`);

type Opts = { to: string[]; cc?: string[]; text: string; mode: 'reply' | 'all' | 'fwd'; userId?: string; existingId?: string };

// Sends an email through the connected Gmail mailbox and records it on the thread.
export async function deliver(threadId: string, o: Opts) {
  const db = supabaseAdmin();
  const { data: th, error } = await db.from('threads').select('*, mailboxes(*)').eq('id', threadId).single();
  if (error || !th) throw new Error('Conversation not found');
  const mb = th.mailboxes;
  const { data: ms } = await db.from('messages').select('*').eq('thread_id', threadId).eq('status', 'sent').order('sent_at');
  const last = ms?.[ms.length - 1];
  const base = (th.subject || '').replace(/^((re|fwd?):\s*)+/i, '');
  const subject = o.mode === 'fwd' ? `Fwd: ${base}` : `Re: ${base}`;

  let text = o.text;
  if (o.mode === 'fwd' && last) {
    text += `\n\n---------- Forwarded message ---------\nFrom: ${last.from_name} <${last.from_email}>\nDate: ${new Date(last.sent_at).toUTCString()}\nSubject: ${th.subject}\n\n${last.body_text || ''}`;
  }

  const head = [
    `From: ${enc(mb.display_name || mb.email)} <${mb.email}>`,
    `To: ${o.to.join(', ')}`,
    ...(o.cc?.length ? [`Cc: ${o.cc.join(', ')}`] : []),
    `Subject: ${enc(subject)}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: base64'
  ];
  if (o.mode !== 'fwd' && last?.rfc_message_id) head.push(`In-Reply-To: ${last.rfc_message_id}`, `References: ${last.rfc_message_id}`);
  const bodyB64 = Buffer.from(text, 'utf8').toString('base64').replace(/(.{76})/g, '$1\r\n');
  const raw = Buffer.from(head.join('\r\n') + '\r\n\r\n' + bodyB64).toString('base64url');

  const gmail = await gmailFor(mb.id);
  const r = await gmail.users.messages.send({ userId: 'me', requestBody: { raw, threadId: o.mode === 'fwd' ? undefined : th.gmail_thread_id } });

  const row = {
    thread_id: threadId, gmail_message_id: r.data.id, from_name: mb.display_name || mb.email, from_email: mb.email,
    to_emails: o.to, cc_emails: o.cc || [], sent_at: new Date().toISOString(), body_text: text,
    snippet: o.text.slice(0, 200), is_outbound: true, status: 'sent', mode: o.mode
  };
  if (o.existingId) await db.from('messages').update(row).eq('id', o.existingId);
  else await db.from('messages').insert({ ...row, created_by: o.userId || null });

  const upd: any = { draft: '' };
  if (th.folder === 'scheduled') upd.folder = 'cleared';
  if ((th.labels || []).includes('Needs reply')) upd.labels = th.labels.filter((l: string) => l !== 'Needs reply');
  await db.from('threads').update(upd).eq('id', threadId);
  await refreshThread(db, threadId);
  if (th.client_id) await db.from('activity').insert({ client_id: th.client_id, thread_id: threadId, actor: o.userId || null, text: `Email sent: ${th.subject}` });
  return r.data.id;
}

export async function schedule(threadId: string, o: Opts & { at: string }) {
  const db = supabaseAdmin();
  const { data: th } = await db.from('threads').select('*, mailboxes(*)').eq('id', threadId).single();
  if (!th) throw new Error('Conversation not found');
  await db.from('messages').insert({
    thread_id: threadId, from_name: th.mailboxes.display_name || th.mailboxes.email, from_email: th.mailboxes.email,
    to_emails: o.to, cc_emails: o.cc || [], sent_at: o.at, body_text: o.text, snippet: o.text.slice(0, 200),
    is_outbound: true, status: 'scheduled', mode: o.mode, created_by: o.userId || null
  });
  await db.from('threads').update({ folder: 'scheduled', draft: '' }).eq('id', threadId);
}
