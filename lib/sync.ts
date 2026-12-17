import { supabaseAdmin } from './supabase/server';
import { gmailFor, hdr, htmlToText, parseAddr, parseList, walk } from './gmail';
import { deliver } from './send';

type DB = ReturnType<typeof supabaseAdmin>;

async function matchClient(db: DB, email?: string) {
  if (!email) return null;
  const e = email.toLowerCase();
  const { data: c } = await db.from('contacts').select('client_id').ilike('email', e).not('client_id', 'is', null).limit(1);
  if (c?.[0]?.client_id) return c[0].client_id;
  const { data: k } = await db.from('clients').select('id').ilike('email', e).limit(1);
  return k?.[0]?.id || null;
}

// Recompute the summary fields on a thread from its messages.
export async function refreshThread(db: DB, id: string, opts: { inbound?: boolean } = {}) {
  const { data: ms } = await db.from('messages')
    .select('from_name,from_email,is_outbound,sent_at,snippet,body_text,attachments,status')
    .eq('thread_id', id).order('sent_at');
  if (!ms?.length) return;
  const sent = ms.filter(x => x.status !== 'scheduled');
  const last = sent[sent.length - 1] || ms[ms.length - 1];
  const upd: any = {
    last_message_at: last.sent_at,
    snippet: (last.snippet || last.body_text || '').replace(/\s+/g, ' ').slice(0, 200),
    message_count: sent.length,
    has_attachments: ms.some(x => (x.attachments || []).length),
    has_outbound: ms.some(x => x.is_outbound && x.status === 'sent'),
    participants: Array.from(new Set(ms.map(x => (x.is_outbound ? 'Me' : x.from_name || x.from_email))))
  };
  if (opts.inbound) {
    upd.unread = true;
    const { data: t } = await db.from('threads').select('folder').eq('id', id).single();
    if (t?.folder === 'cleared') upd.folder = 'inbox'; // a new reply brings a cleared conversation back to Triage
  }
  await db.from('threads').update(upd).eq('id', id);
}

export async function importMessage(gmail: any, mb: any, id: string) {
  const db = supabaseAdmin();
  const { data: exists } = await db.from('messages').select('id').eq('gmail_message_id', id).maybeSingle();
  if (exists) return false;
  let m: any;
  try { m = (await gmail.users.messages.get({ userId: 'me', id, format: 'full' })).data; }
  catch (e: any) { if (e.code === 404) return false; throw e; }
  const L: string[] = m.labelIds || [];
  if (L.some(l => ['DRAFT', 'SPAM', 'TRASH', 'CHAT'].includes(l))) return false;

  const from = parseAddr(hdr(m, 'From'));
  const outbound = L.includes('SENT') || from.email === mb.email.toLowerCase();
  const body = walk(m.payload);
  const text = body.text || htmlToText(body.html);
  const sentAt = new Date(Number(m.internalDate) || Date.now()).toISOString();
  const subject = hdr(m, 'Subject') || '(no subject)';
  const to = parseList(hdr(m, 'To'));

  let { data: th } = await db.from('threads').select('*').eq('mailbox_id', mb.id).eq('gmail_thread_id', m.threadId).maybeSingle();
  if (!th) {
    const client_id = await matchClient(db, outbound ? to[0] : from.email);
    const ins = await db.from('threads').insert({
      mailbox_id: mb.id, gmail_thread_id: m.threadId, subject, client_id,
      folder: outbound ? 'cleared' : 'inbox', unread: !outbound, last_message_at: sentAt
    }).select().single();
    th = ins.data;
    if (!th) th = (await db.from('threads').select('*').eq('mailbox_id', mb.id).eq('gmail_thread_id', m.threadId).single()).data;
  }

  const { error } = await db.from('messages').insert({
    thread_id: th.id, gmail_message_id: id, from_name: from.name, from_email: from.email,
    to_emails: to, cc_emails: parseList(hdr(m, 'Cc')), sent_at: sentAt,
    body_text: text, body_html: body.html || null, snippet: m.snippet || '',
    rfc_message_id: hdr(m, 'Message-ID') || hdr(m, 'Message-Id'), is_outbound: outbound, attachments: body.att
  });
  if (error) { if (error.code === '23505') return false; throw error; }
  await refreshThread(db, th.id, { inbound: !outbound });
  if (!outbound && th.client_id) await db.from('activity').insert({ client_id: th.client_id, thread_id: th.id, text: `Email received: ${subject}` });
  return true;
}

async function inChunks<T>(items: T[], size: number, fn: (x: T) => Promise<any>) {
  for (let i = 0; i < items.length; i += size) await Promise.all(items.slice(i, i + size).map(fn));
}

export async function syncMailbox(mb: any): Promise<number> {
  const db = supabaseAdmin();
  const gmail = await gmailFor(mb.id);
  let ids: string[] = [];
  let historyId = mb.history_id;

  if (mb.history_id) {
    try {
      let pageToken: string | undefined;
      do {
        const r = await gmail.users.history.list({ userId: 'me', startHistoryId: mb.history_id, historyTypes: ['messageAdded'], pageToken });
        for (const h of r.data.history || []) for (const a of h.messagesAdded || []) if (a.message?.id) ids.push(a.message.id);
        historyId = r.data.historyId || historyId;
        pageToken = r.data.nextPageToken || undefined;
      } while (pageToken);
    } catch (e: any) {
      if (e.code === 404) return syncMailbox({ ...mb, history_id: null }); // history too old, do a fresh import
      throw e;
    }
  } else {
    historyId = (await gmail.users.getProfile({ userId: 'me' })).data.historyId;
    const days = Number(process.env.INITIAL_SYNC_DAYS || 30);
    const r = await gmail.users.messages.list({ userId: 'me', q: `newer_than:${days}d -in:chats -in:spam -in:trash`, maxResults: 300 });
    ids = (r.data.messages || []).map(x => x.id!).reverse();
  }

  ids = Array.from(new Set(ids));
  let added = 0;
  await inChunks(ids, 8, async id => { if (await importMessage(gmail, mb, id)) added++; });
  await db.from('mailboxes').update({ history_id: historyId, last_synced_at: new Date().toISOString(), last_error: null }).eq('id', mb.id);
  return added;
}

// Runs every few minutes: bring back snoozed mail, send scheduled mail, fetch new mail.
export async function runTick() {
  const db = supabaseAdmin();
  const now = new Date().toISOString();
  const out: any = { woke: 0, sent: 0, synced: {} };

  const { data: woke } = await db.from('threads').update({ folder: 'inbox', unread: true, snooze_until: null })
    .eq('folder', 'later').lte('snooze_until', now).select('id');
  out.woke = woke?.length || 0;

  const { data: due } = await db.from('messages').select('*').eq('status', 'scheduled').lte('sent_at', now).limit(20);
  for (const m of due || []) {
    try {
      await deliver(m.thread_id, { to: m.to_emails, cc: m.cc_emails, text: m.body_text, mode: m.mode || 'reply', existingId: m.id });
      out.sent++;
    } catch (e: any) {
      await db.from('messages').update({ status: 'failed' }).eq('id', m.id);
      console.error('scheduled send failed', e?.message);
    }
  }

  const { data: mbs } = await db.from('mailboxes').select('*');
  for (const mb of mbs || []) {
    try { out.synced[mb.email] = await syncMailbox(mb); }
    catch (e: any) {
      out.synced[mb.email] = 'error';
      await db.from('mailboxes').update({ last_error: String(e?.message || e).slice(0, 500) }).eq('id', mb.id);
    }
  }
  return out;
}
