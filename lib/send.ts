import { supabaseAdmin } from './supabase/server';
import { gmailFor } from './gmail';
import { missingColumn, refreshThread } from './sync';

const enc = (s: string) => (/^[\x20-\x7E]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s).toString('base64')}?=`);

export type Mode = 'reply' | 'all' | 'fwd' | 'new';
type Opts = {
  to: string[]; cc?: string[]; text: string; mode: Mode; userId?: string; existingId?: string;
  fromMailboxId?: string | null;  // reply from another connected ID (e.g. nikhar@ instead of accounting@)
  ccShared?: boolean;              // keep the conversation's own mailbox in Cc so the client's answer comes back to it
  requestId?: string | null;       // the first email of a document request
};

// Every email Kaarbon sends carries its own row id, so the copy Gmail keeps in Sent
// is recognised by the sync and never shown twice (see importMessage).
export const KAARBON_HEADER = 'X-Kaarbon-Message';

// A new email's conversation has no Gmail thread until it is sent.
export const PENDING = 'pending:';
export const isPending = (th: any) => String(th?.gmail_thread_id || '').startsWith(PENDING);

// Which mailbox sends: the chosen one, the one a scheduled email was saved with, or the conversation's own.
async function senderFor(db: any, th: any, o: Opts) {
  let id = o.fromMailboxId || null;
  if (!id && o.existingId) {
    const { data, error } = await db.from('messages').select('send_mailbox_id').eq('id', o.existingId).maybeSingle();
    if (!error) id = data?.send_mailbox_id || null;
  }
  if (!id || id === th.mailbox_id) {
    if (!th.mailboxes) throw new Error('That email ID is no longer connected. Pick another in From.');
    return th.mailboxes;
  }
  const { data: mb } = await db.from('mailboxes').select('*').eq('id', id).maybeSingle();
  if (!mb) throw new Error('That email ID is no longer connected. Pick another in From.');
  return mb;
}

// Insert or update a message row; works before and after the newer migrations.
const OPTIONAL = ['send_mailbox_id', 'request_id', 'last_error', 'sending_at'];
async function saveRow(db: any, row: any, existingId?: string): Promise<string> {
  const run = (r: any) => (existingId ? db.from('messages').update(r).eq('id', existingId).select('id') : db.from('messages').insert(r).select('id').single());
  let { data, error } = await run(row);
  if (error && missingColumn(error)) {
    const rest = { ...row }; OPTIONAL.forEach(k => delete rest[k]);
    ({ data, error } = await run(rest));
  }
  if (error) throw error;
  return existingId || (data as any)?.id;
}

export const withShared = (cc: string[], to: string[], shared: string, from: string) => {
  const has = (e: string) => [...to, ...cc].some(x => x.toLowerCase() === e.toLowerCase());
  return shared && shared.toLowerCase() !== from.toLowerCase() && !has(shared) ? [...cc, shared] : cc;
};

// Raised when Gmail accepted the email but saving the result failed: never retry these.
export class SentButNotSaved extends Error { sent = true; }

// Sends an email through the connected Gmail mailbox and records it on the thread.
// The row is written first (status 'sending'), so a crash can never lead to a second copy.
export async function deliver(threadId: string, o: Opts) {
  const db = supabaseAdmin();
  const { data: th, error } = await db.from('threads').select('*, mailboxes(*)').eq('id', threadId).single();
  if (error || !th) throw new Error('Conversation not found');
  const mb = await senderFor(db, th, o);
  const own = mb.id === th.mailbox_id;
  const fresh = isPending(th) || o.mode === 'new';
  const { data: ms } = await db.from('messages').select('*').eq('thread_id', threadId).eq('status', 'sent').order('sent_at');
  const last = ms?.[ms.length - 1];
  const chain = (ms || []).map((x: any) => x.rfc_message_id).filter(Boolean).slice(-10);
  const parent = chain[chain.length - 1];
  const cc = !own && o.ccShared && !fresh ? withShared(o.cc || [], o.to, th.mailboxes.email, mb.email) : (o.cc || []);
  const base = (th.subject || '').replace(/^((re|fwd?):\s*)+/i, '');
  const subject = fresh ? (th.subject || '(no subject)') : o.mode === 'fwd' ? `Fwd: ${base}` : `Re: ${base}`;

  let text = o.text;
  if (o.mode === 'fwd' && last) {
    text += `\n\n---------- Forwarded message ---------\nFrom: ${last.from_name} <${last.from_email}>\nDate: ${new Date(last.sent_at).toUTCString()}\nSubject: ${th.subject}\n\n${last.body_text || ''}`;
  }

  // 1. Claim or create the row before anything leaves.
  const base_row: any = {
    thread_id: threadId, from_name: mb.display_name || mb.email, from_email: mb.email,
    to_emails: o.to, cc_emails: cc, body_text: text, snippet: o.text.slice(0, 200),
    is_outbound: true, mode: fresh ? 'new' : o.mode, send_mailbox_id: mb.id
  };
  let rowId = o.existingId;
  // Before the 20261218100000 database update, 'sending' is not an allowed status:
  // then work as before (send first, record after) so nothing stops working.
  const legacy = (e: any) => e && (e.code === '23514' || /messages_status_check/.test(e.message || ''));
  let oldDb = false;
  if (rowId) {
    // A scheduled email: only the caller that moves it from 'scheduled' to 'sending' may send it.
    const claim: any = await db.from('messages').update({ status: 'sending', sending_at: new Date().toISOString() })
      .eq('id', rowId).in('status', ['scheduled', 'failed']).select('*');
    let claimed = claim.data;
    if (claim.error && missingColumn(claim.error)) {
      const again: any = await db.from('messages').update({ status: 'sending' }).eq('id', rowId).in('status', ['scheduled', 'failed']).select('*');
      if (again.error && legacy(again.error)) oldDb = true; else claimed = again.data;
    } else if (claim.error && legacy(claim.error)) oldDb = true;
    if (oldDb) {
      const { data: still } = await db.from('messages').select('*').eq('id', rowId).in('status', ['scheduled', 'failed']).limit(1);
      claimed = still;
    }
    if (!claimed?.length) return null;            // already sent, being sent, or cancelled
    if (!o.requestId) o.requestId = (claimed[0] as any).request_id || null;
  } else {
    try {
      rowId = await saveRow(db, { ...base_row, status: 'sending', sent_at: new Date().toISOString(), created_by: o.userId || null, request_id: o.requestId || null, sending_at: new Date().toISOString() });
    } catch (e: any) {
      if (!legacy(e)) throw e;
      oldDb = true; rowId = undefined;
    }
  }

  const head = [
    `From: ${enc(mb.display_name || mb.email)} <${mb.email}>`,
    `To: ${o.to.join(', ')}`,
    ...(cc.length ? [`Cc: ${cc.join(', ')}`] : []),
    `Subject: ${enc(subject)}`,
    ...(rowId ? [`${KAARBON_HEADER}: ${rowId}`] : []),
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: base64'
  ];
  if (!fresh && o.mode !== 'fwd' && parent) head.push(`In-Reply-To: ${parent}`, `References: ${chain.join(' ')}`);
  const bodyB64 = Buffer.from(text, 'utf8').toString('base64').replace(/(.{76})/g, '$1\r\n');
  const raw = Buffer.from(head.join('\r\n') + '\r\n\r\n' + bodyB64).toString('base64url');

  // 2. Send. If Gmail refuses, nothing went out: record why, so it can be retried.
  let r: any;
  try {
    const gmail = await gmailFor(mb.id);
    // A new email starts its own Gmail thread; another account cannot add to this mailbox's thread.
    r = await gmail.users.messages.send({ userId: 'me', requestBody: { raw, threadId: fresh || o.mode === 'fwd' || !own ? undefined : th.gmail_thread_id } });
  } catch (e: any) {
    const msg = String(e?.message || e).slice(0, 500);
    if (o.existingId) {
      const { error: fe } = await db.from('messages').update({ status: 'failed', last_error: msg }).eq('id', rowId);
      if (fe) await db.from('messages').update({ status: 'failed' }).eq('id', rowId);
    } else if (rowId) await db.from('messages').delete().eq('id', rowId);
    throw e;
  }

  // 3. Gmail accepted it. From here on, never send again: save what we can.
  try {
    let rfc: string | null = null;
    try {
      const gmail = await gmailFor(mb.id);
      const meta = await gmail.users.messages.get({ userId: 'me', id: r.data.id, format: 'metadata', metadataHeaders: ['Message-ID'] });
      rfc = (meta.data.payload?.headers || []).find((h: any) => h.name.toLowerCase() === 'message-id')?.value || null;
    } catch { /* not essential */ }

    await saveRow(db, {
      ...base_row, gmail_message_id: r.data.id, sent_at: new Date().toISOString(), status: 'sent', rfc_message_id: rfc, last_error: null,
      ...(rowId ? {} : { created_by: o.userId || null, request_id: o.requestId || null })
    }, rowId);

    const upd: any = { draft: '' };
    if (fresh && r.data.threadId) upd.gmail_thread_id = r.data.threadId;  // replies from the client now find this conversation
    if (th.folder === 'scheduled') upd.folder = 'cleared';
    if ((th.labels || []).includes('Needs reply')) upd.labels = th.labels.filter((l: string) => l !== 'Needs reply');
    const { error: upErr } = await db.from('threads').update(upd).eq('id', threadId);
    if (upErr && upd.gmail_thread_id) {   // that Gmail thread is already known: keep the rest of the update
      delete upd.gmail_thread_id; await db.from('threads').update(upd).eq('id', threadId);
    }
    await refreshThread(db, threadId);
    if (th.client_id) await db.from('activity').insert({ client_id: th.client_id, thread_id: threadId, actor: o.userId || null, text: `Email sent from ${mb.email}: ${subject}` });
    if (o.requestId) await (await import('./outbox')).requestSent(db, o.requestId, new Date());
  } catch (e: any) {
    console.error('sent but not fully saved', e?.message);
    if (rowId) await db.from('messages').update({ status: 'sent', gmail_message_id: r.data.id }).eq('id', rowId);
    throw new SentButNotSaved('The email was sent, but Kaarbon could not finish saving it. Do not send it again.');
  }
  return r.data.id;
}

export async function schedule(threadId: string, o: Opts & { at: string }) {
  const db = supabaseAdmin();
  const { data: th } = await db.from('threads').select('*, mailboxes(*)').eq('id', threadId).single();
  if (!th) throw new Error('Conversation not found');
  const mb = await senderFor(db, th, o);
  const fresh = isPending(th) || o.mode === 'new';
  const cc = mb.id !== th.mailbox_id && o.ccShared && !fresh ? withShared(o.cc || [], o.to, th.mailboxes.email, mb.email) : (o.cc || []);
  const id = await saveRow(db, {
    thread_id: threadId, from_name: mb.display_name || mb.email, from_email: mb.email,
    to_emails: o.to, cc_emails: cc, sent_at: o.at, body_text: o.text, snippet: o.text.slice(0, 200),
    is_outbound: true, status: 'scheduled', mode: fresh ? 'new' : o.mode, created_by: o.userId || null, send_mailbox_id: mb.id,
    request_id: o.requestId || null
  });
  await db.from('threads').update({ folder: 'scheduled', draft: '' }).eq('id', threadId);
  return id;
}
