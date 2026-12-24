// New emails, send later, document requests with automatic reminders, and
// monthly repeating requests. Runs on the server (API routes and the one-minute timer).
import { randomUUID } from 'node:crypto';
import { supabaseAdmin } from './supabase/server';
import { deliver, schedule, PENDING, isPending, SentButNotSaved } from './send';
import { matchClient } from './sync';
import {
  nextReminder, reminderEmail, requestEmail, fillPlaceholders, nextMonthlyRun, parseEmails,
  atLocal, addDays, localDate, checkSendAt, MAX_REMINDERS, type ReminderMode
} from './requests';

type DB = any;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isId = (v: any) => typeof v === 'string' && UUID.test(v);
export class UserError extends Error { status = 400; }
const fail = (m: string): never => { throw new UserError(m); };

// ---------------------------------------------------------------------------
// New email (send now or later)
// ---------------------------------------------------------------------------
export type NewEmail = {
  userId?: string | null; from: string; to: string[]; cc?: string[]; subject: string; body: string;
  clientId?: string | null; at?: Date | null; requestId?: string | null; now?: Date; trusted?: boolean;
};

export function checkEmail(o: NewEmail) {
  if (!isId(o.from)) fail('Pick the email ID to send from.');
  const to = parseEmails(o.to), cc = parseEmails(o.cc || []);
  if (to.bad.length || cc.bad.length) fail(`Check these addresses: ${[...to.bad, ...cc.bad].join(', ')}`);
  if (!to.ok.length) fail('Add at least one recipient.');
  if (to.ok.length + cc.ok.length > 50) fail('Too many recipients (50 at most).');
  if (!o.subject?.trim()) fail('Add a subject.');
  if (o.subject.length > 250) fail('The subject is too long.');
  if (!o.body?.trim()) fail('The message is empty.');
  if (o.body.length > 20000) fail('The message is too long.');
  if (o.at && !o.trusted) { const bad = checkSendAt(o.at, o.now || new Date()); if (bad) fail(bad); }
  return { to: to.ok, cc: cc.ok };
}

export async function composeEmail(o: NewEmail) {
  const db = supabaseAdmin();
  const { to, cc } = checkEmail(o);
  const { data: mb } = await db.from('mailboxes').select('id,email').eq('id', o.from).maybeSingle();
  if (!mb) fail('That email ID is no longer connected. Pick another in From.');
  const clientId = isId(o.clientId) ? o.clientId : await matchClient(db, to[0]);
  const id = randomUUID();
  const { error } = await db.from('threads').insert({
    id, mailbox_id: mb.id, gmail_thread_id: PENDING + id, subject: o.subject.trim(), client_id: clientId || null,
    folder: o.at ? 'scheduled' : 'cleared', unread: false, last_message_at: (o.at || new Date()).toISOString(),
    snippet: o.body.slice(0, 200), participants: ['To: ' + to[0]]
  });
  if (error) throw error;
  if (o.requestId) await db.from('client_requests').update({ thread_id: id }).eq('id', o.requestId);
  const opts = { to, cc, text: o.body, mode: 'new' as const, userId: o.userId || undefined, fromMailboxId: mb.id, requestId: o.requestId || null };
  try {
    if (o.at) await schedule(id, { ...opts, at: o.at.toISOString() });
    else await deliver(id, opts);
  } catch (e) {
    if (!(e instanceof SentButNotSaved)) await db.from('threads').delete().eq('id', id); // nothing went out: leave no trace
    throw e;
  }
  return { threadId: id };
}

// ---------------------------------------------------------------------------
// Document requests
// ---------------------------------------------------------------------------
export type NewRequest = Omit<NewEmail, "body"> & { body?: string;
  message: string; items: string[]; due?: string | null;
  reminderMode?: ReminderMode; reminderEvery?: number | null; reminderNote?: string | null;
  maxReminders?: number; stopOnReply?: boolean; followUp?: string | null; seriesId?: string | null;
};

const MODES: ReminderMode[] = ['off', 'gentle', 'urgent', 'custom'];
export function checkRequest(o: NewRequest) {
  const items = (o.items || []).map(x => String(x || '').trim()).filter(Boolean);
  if (!items.length) fail('Add at least one document or item to request.');
  if (items.length > 40) fail('That is a lot of items: 40 at most.');
  if (items.some(x => x.length > 200)) fail('Keep each item under 200 characters.');
  const mode = (o.reminderMode || 'gentle') as ReminderMode;
  if (!MODES.includes(mode)) fail('Pick how often to remind.');
  const every = mode === 'custom' ? Math.round(Number(o.reminderEvery)) : null;
  if (mode === 'custom' && !(every && every >= 1 && every <= 30)) fail('Remind every 1 to 30 days.');
  const max = o.maxReminders == null ? MAX_REMINDERS : Math.round(Number(o.maxReminders));
  if (!(max >= 0 && max <= 10)) fail('Send 0 to 10 reminders.');
  const due = o.due || null;
  if (due && !/^\d{4}-\d{2}-\d{2}$/.test(due)) fail('Pick a valid due date.');
  const sendDay = localDate(o.at || o.now || new Date());
  if (due && due < sendDay) fail('The due date is before the request goes out.');
  if (o.followUp && !isId(o.followUp)) fail('Pick who follows up.');
  return { items, mode, every, max, due };
}

// Kaarbon only sees a client's reply in a mailbox that is switched on (synced).
async function checkWatched(db: DB, mailboxId: string) {
  const { data: mb } = await db.from('mailboxes').select('id,email,sync_enabled').eq('id', mailboxId).maybeSingle();
  if (!mb) fail('That email ID is no longer connected. Pick another in From.');
  if (mb.sync_enabled === false) fail(`${mb.email} is switched off in Settings → Mailboxes, so Kaarbon cannot see the client's reply and would keep reminding. Send from an ID that is switched on.`);
}

export async function createRequest(o: NewRequest) {
  const db = supabaseAdmin();
  const { to, cc } = checkEmail({ ...o, body: o.message || ' ' });
  const r = checkRequest(o);
  await checkWatched(db, o.from);
  const message = o.message.trim();
  const { data: req, error } = await db.from('client_requests').insert({
    client_id: isId(o.clientId) ? o.clientId : null, series_id: o.seriesId || null, mailbox_id: o.from,
    to_emails: to, cc_emails: cc, subject: o.subject.trim(), message, due_date: r.due,
    reminder_mode: r.mode, reminder_every: r.every, reminder_note: o.reminderNote?.trim() || null,
    max_reminders: r.max, send_at: (o.at || new Date()).toISOString(), status: 'scheduled',
    stop_on_reply: o.stopOnReply !== false, follow_up: o.followUp || null, created_by: o.userId || null
  }).select('*').single();
  if (error) throw error;
  const { error: itemsError } = await db.from('client_request_items').insert(r.items.map((title, position) => ({ request_id: req.id, title, position })));
  if (itemsError) { await db.from('client_requests').delete().eq('id', req.id); throw itemsError; }
  try {
    const { threadId } = await composeEmail({ ...o, to, cc, body: requestEmail(message, r.items, r.due), requestId: req.id, clientId: req.client_id || o.clientId });
    if (!req.client_id) {
      const { data: th } = await db.from('threads').select('client_id').eq('id', threadId).maybeSingle();
      if (th?.client_id) await db.from('client_requests').update({ client_id: th.client_id }).eq('id', req.id);
    }
    return { requestId: req.id, threadId };
  } catch (e) {
    if (!(e instanceof SentButNotSaved)) await db.from('client_requests').delete().eq('id', req.id);
    throw e;
  }
}

// When the next reminder (or the final "no reply" check) is due.
export function planNext(req: any, lastSentAt: Date, sent: number, now: Date): Date | null {
  const n = nextReminder({ mode: req.reminder_mode, every: req.reminder_every, due: req.due_date, sent, max: req.max_reminders ?? MAX_REMINDERS, lastSentAt }, now);
  if (n) return n;
  if (req.reminder_mode === 'off') return req.due_date ? atLocal(addDays(req.due_date, 1)) : null;
  const check = atLocal(addDays(localDate(lastSentAt), 2));      // two days after the last reminder
  return check.getTime() > now.getTime() ? check : new Date(now.getTime() + 3_600_000);
}

// The request's first email went out.
export async function requestSent(db: DB, requestId: string, at: Date) {
  const { data: req } = await db.from('client_requests').select('*').eq('id', requestId).maybeSingle();
  if (!req || !['scheduled', 'failed'].includes(req.status)) return;
  await db.from('client_requests').update({
    status: 'waiting', sent_at: at.toISOString(), last_sent_at: at.toISOString(), last_error: null, failures: 0,
    next_reminder_at: planNext(req, at, 0, at)?.toISOString() || null
  }).eq('id', requestId);
  if (req.client_id) await db.from('activity').insert({ client_id: req.client_id, thread_id: req.thread_id, actor: req.created_by, text: `Document request sent: ${req.subject}` });
}

// A client answered on a conversation with an open request.
export async function clientReplied(db: DB, threadId: string, fromEmail: string, at: string) {
  const { data: reqs, error } = await db.from('client_requests').select('*').eq('thread_id', threadId).in('status', ['waiting', 'no_response']);
  if (error || !reqs?.length) return 0;
  for (const req of reqs) {
    if (req.sent_at && at < req.sent_at) continue;   // an older email in the conversation
    const patch: any = { replied_at: at };
    if (req.stop_on_reply || req.status === 'no_response') Object.assign(patch, { status: 'replied', next_reminder_at: null });
    await db.from('client_requests').update(patch).eq('id', req.id);
    const owner = req.follow_up || req.created_by;
    if (owner) await db.from('threads').update({ assignee: owner }).eq('id', threadId).is('assignee', null);
    if (req.client_id) await db.from('activity').insert({ client_id: req.client_id, thread_id: threadId, text: `Client replied to the document request (${fromEmail})${patch.status ? ': reminders stopped' : ''}` });
  }
  return reqs.length;
}

// A client sent attachments in a separate email (not a reply) while a request is open:
// flag it to whoever handles the request. Reminders keep going until items are ticked.
export async function clientSentElsewhere(db: DB, threadId: string, clientId: string | null, fromEmail: string, subject: string) {
  if (!clientId) return 0;
  const { data: own } = await db.from('client_requests').select('id').eq('thread_id', threadId).limit(1);
  if (own?.length) return 0;
  const { data: open, error } = await db.from('client_requests').select('*').eq('client_id', clientId).in('status', ['waiting', 'no_response']);
  if (error || !open?.length) return 0;
  const owner = open[0].follow_up || open[0].created_by;
  if (owner) await db.from('threads').update({ assignee: owner }).eq('id', threadId).is('assignee', null);
  await db.from('activity').insert({ client_id: clientId, thread_id: threadId,
    text: `${fromEmail} sent attachments in a separate email ("${subject}") while ${open.length === 1 ? `the request "${open[0].subject}" is` : `${open.length} requests are`} open: tick the documents received` });
  return open.length;
}

// ---------------------------------------------------------------------------
// The timer's work (called from runTick, with a time budget)
// ---------------------------------------------------------------------------
const STALE_MS = 15 * 60_000;

export async function sendDue(db: DB, now: Date, until: number) {
  let sent = 0, failed = 0;
  // An email that was being sent when the server stopped: we cannot know whether it left.
  await db.from('messages').update({ status: 'failed', last_error: 'Kaarbon stopped while sending this email. Check Sent in Gmail before trying again.' })
    .eq('status', 'sending').lte('sending_at', new Date(now.getTime() - STALE_MS).toISOString());
  const { data: due, error } = await db.from('messages').select('*').eq('status', 'scheduled').lte('sent_at', now.toISOString()).order('sent_at').limit(25);
  if (error) throw error;
  for (const m of due || []) {
    if (Date.now() >= until) break;
    try {
      const ok = await deliver(m.thread_id, { to: m.to_emails, cc: m.cc_emails, text: m.body_text, mode: m.mode || 'reply', existingId: m.id });
      if (ok) sent++;
    } catch (e: any) {
      if (e instanceof SentButNotSaved) { sent++; continue; }
      failed++;
      console.error('scheduled send failed', e?.message);
      if (m.request_id) await db.from('client_requests').update({ status: 'failed', last_error: String(e?.message || e).slice(0, 500) }).eq('id', m.request_id).eq('status', 'scheduled');
    }
  }
  return { sent, failed };
}

async function outstandingItems(db: DB, requestId: string) {
  const { data } = await db.from('client_request_items').select('title,done,position').eq('request_id', requestId).order('position');
  return (data || []).filter((x: any) => !x.done).map((x: any) => x.title);
}

export async function sendReminder(db: DB, req: any, now: Date, opts: { manual?: boolean } = {}) {
  if (!req.thread_id) {
    await db.from('client_requests').update({ status: 'failed', last_error: 'The email conversation was deleted.' }).eq('id', req.id);
    return 'failed';
  }
  const outstanding = await outstandingItems(db, req.id);
  if (!outstanding.length) {
    await db.from('client_requests').update({ status: 'complete', next_reminder_at: null }).eq('id', req.id).eq('status', 'waiting');
    return 'complete';
  }
  const n = req.reminders_sent || 0;
  // Claim this reminder number first, so two runs can never send the same reminder.
  const { data: claimed } = await db.from('client_requests').update({ reminders_sent: n + 1, next_reminder_at: null })
    .eq('id', req.id).eq('reminders_sent', n).in('status', opts.manual ? ['waiting', 'no_response', 'replied'] : ['waiting']).select('id');
  if (!claimed?.length) return 'skipped';
  const text = reminderEmail({ n: n + 1, max: req.max_reminders, outstanding, due: req.due_date, note: req.reminder_note, now });
  try {
    await deliver(req.thread_id, { to: req.to_emails, cc: req.cc_emails || [], text, mode: 'reply', fromMailboxId: req.mailbox_id, userId: undefined });
  } catch (e: any) {
    if (!(e instanceof SentButNotSaved)) {
      const failures = (req.failures || 0) + 1;
      await db.from('client_requests').update({
        reminders_sent: n, failures, last_error: String(e?.message || e).slice(0, 500),
        ...(failures >= 3 ? { status: 'failed', next_reminder_at: null } : { next_reminder_at: new Date(now.getTime() + 3_600_000).toISOString() })
      }).eq('id', req.id);
      return 'failed';
    }
  }
  const patch: any = { last_sent_at: now.toISOString(), failures: 0, last_error: null, next_reminder_at: planNext(req, now, n + 1, now)?.toISOString() || null };
  if (opts.manual && req.status !== 'waiting') patch.status = 'waiting';
  await db.from('client_requests').update(patch).eq('id', req.id);
  return 'sent';
}

export async function sendReminders(db: DB, now: Date, until: number) {
  const out = { reminded: 0, noResponse: 0 };
  const { data: due, error } = await db.from('client_requests').select('*').eq('status', 'waiting').lte('next_reminder_at', now.toISOString()).order('next_reminder_at').limit(25);
  if (error) return out;          // before the migration: nothing to do
  for (const req of due || []) {
    if (Date.now() >= until) break;
    const final = req.reminder_mode === 'off' || (req.reminders_sent || 0) >= (req.max_reminders ?? MAX_REMINDERS);
    if (final) {
      const { data: claimed } = await db.from('client_requests').update({ status: 'no_response', next_reminder_at: null })
        .eq('id', req.id).eq('status', 'waiting').select('id');
      if (!claimed?.length) continue;
      out.noResponse++;
      const owner = req.follow_up || req.created_by;
      if (req.thread_id && owner) await db.from('threads').update({ assignee: owner, folder: 'inbox', unread: true }).eq('id', req.thread_id);
      if (req.client_id) await db.from('activity').insert({ client_id: req.client_id, thread_id: req.thread_id, text: `No reply to the document request after ${req.reminders_sent || 0} reminder(s): follow up with the client` });
      continue;
    }
    if ((await sendReminder(db, req, now)) === 'sent') out.reminded++;
  }
  return out;
}

// Who gets a group's monthly request: the client's own email, else its first contact with an email.
async function seriesTargets(db: DB, s: any) {
  const targets: { clientId: string | null; name: string; contact: string | null; to: string[] }[] = [];
  const skipped: string[] = [];
  const forClient = async (c: any) => {
    if (!c) return;
    let to = parseEmails(c.email || '').ok, contact: string | null = null;
    if (!to.length) {
      const { data: people } = await db.from('contacts').select('name,email').eq('client_id', c.id).not('email', 'is', null).order('name').limit(1);
      const p = (people || []).find((x: any) => parseEmails(x.email).ok.length);
      if (p) { to = parseEmails(p.email).ok; contact = p.name; }
    }
    if (to.length) targets.push({ clientId: c.id, name: c.name, contact, to }); else skipped.push(c.name);
  };
  if (s.client_id) {
    const { data: c } = await db.from('clients').select('id,name,email').eq('id', s.client_id).maybeSingle();
    if (c && s.to_emails?.length) targets.push({ clientId: c.id, name: c.name, contact: null, to: s.to_emails });
    else await forClient(c);
  } else {
    const { data: members } = await db.from('client_group_members').select('client_id,contact_id').eq('group_id', s.group_id);
    const seen = new Set<string>();
    for (const m of members || []) {
      if (m.client_id && !seen.has('c' + m.client_id)) {
        seen.add('c' + m.client_id);
        const { data: c } = await db.from('clients').select('id,name,email').eq('id', m.client_id).maybeSingle();
        await forClient(c);
      } else if (m.contact_id && !seen.has('p' + m.contact_id)) {
        seen.add('p' + m.contact_id);
        const { data: p } = await db.from('contacts').select('id,name,email,client_id').eq('id', m.contact_id).maybeSingle();
        const to = parseEmails(p?.email || '').ok;
        if (p && to.length) {
          const { data: c } = p.client_id ? await db.from('clients').select('name').eq('id', p.client_id).maybeSingle() : { data: null };
          targets.push({ clientId: p.client_id || null, name: c?.name || p.name, contact: p.name, to });
        } else if (p) skipped.push(p.name);
      }
    }
  }
  return { targets, skipped };
}

export async function runSeries(db: DB, s: any, now: Date) {
  const { targets, skipped } = await seriesTargets(db, s);
  let made = 0; const errors: string[] = [];
  for (const t of targets) {
    const due = s.due_days != null ? addDays(localDate(now), s.due_days) : null;
    const ctx = { client: t.name, contact: t.contact, now, due };
    try {
      await createRequest({
        userId: s.created_by, from: s.mailbox_id, to: t.to, cc: s.cc_emails || [], clientId: t.clientId,
        subject: fillPlaceholders(s.subject, ctx), message: fillPlaceholders(s.message, ctx), items: (s.items || []).map((x: string) => fillPlaceholders(x, ctx)),
        due, reminderMode: s.reminder_mode, reminderEvery: s.reminder_every, maxReminders: s.max_reminders,
        stopOnReply: s.stop_on_reply, followUp: s.follow_up, seriesId: s.id, at: now, now, trusted: true
      });
      made++;
    } catch (e: any) { errors.push(`${t.name}: ${e?.message || e}`); }
  }
  const parts = [`${made} request${made === 1 ? '' : 's'} created`];
  if (skipped.length) parts.push(`no email address for ${skipped.join(', ')}`);
  if (errors.length) parts.push(`problems: ${errors.join('; ')}`);
  return { made, skipped, errors, summary: parts.join(' · ') };
}

export async function runDueSeries(db: DB, now: Date, until: number) {
  let runs = 0;
  const { data: due, error } = await db.from('request_series').select('*').eq('active', true).lte('next_run_at', now.toISOString()).limit(5);
  if (error) return runs;
  for (const s of due || []) {
    if (Date.now() >= until) break;
    // Claim this month's run first: it can only happen once.
    const next = nextMonthlyRun(s.day_of_month, s.send_time, now).toISOString();
    const { data: claimed } = await db.from('request_series').update({ next_run_at: next, last_run_at: now.toISOString() })
      .eq('id', s.id).eq('next_run_at', s.next_run_at).select('id');
    if (!claimed?.length) continue;
    const r = await runSeries(db, s, now);
    await db.from('request_series').update({ last_result: `${localDate(now)}: ${r.summary}`.slice(0, 1000) }).eq('id', s.id);
    runs++;
  }
  return runs;
}

// ---------------------------------------------------------------------------
// Team actions on scheduled emails and requests
// ---------------------------------------------------------------------------
export async function messageAction(messageId: string, action: string, b: any, userId: string) {
  const db = supabaseAdmin();
  const { data: m } = await db.from('messages').select('*').eq('id', messageId).maybeSingle();
  if (!m) fail('That email was not found. It may have been sent already.');
  const { data: th } = await db.from('threads').select('*').eq('id', m.thread_id).maybeSingle();
  if (action === 'cancel') {
    const { data: gone } = await db.from('messages').delete().eq('id', m.id).in('status', ['scheduled', 'failed']).select('id');
    if (!gone?.length) fail('Too late to cancel: it is already being sent.');
    if (m.request_id) await db.from('client_requests').update({ status: 'cancelled', next_reminder_at: null }).eq('id', m.request_id);
    if (th && isPending(th)) await db.from('threads').delete().eq('id', th.id);
    else if (th) {
      const { data: left } = await db.from('messages').select('id').eq('thread_id', th.id).eq('status', 'scheduled').limit(1);
      if (!left?.length && th.folder === 'scheduled') await db.from('threads').update({ folder: 'cleared' }).eq('id', th.id);
    }
    return { cancelled: true, threadGone: !!(th && isPending(th)) };
  }
  if (action === 'reschedule' || action === 'edit') {
    const patch: any = {};
    if (action === 'reschedule' || b.at) {
      const at = new Date(b.at); const bad = checkSendAt(at, new Date()); if (bad) fail(bad);
      Object.assign(patch, { sent_at: at.toISOString(), status: 'scheduled', last_error: null });
    }
    if (action === 'edit') {
      const to = parseEmails(b.to ?? m.to_emails), cc = parseEmails(b.cc ?? m.cc_emails);
      if (to.bad.length || cc.bad.length) fail(`Check these addresses: ${[...to.bad, ...cc.bad].join(', ')}`);
      if (!to.ok.length) fail('Add at least one recipient.');
      const text = String(b.body ?? m.body_text ?? '').trim(); if (!text) fail('The message is empty.');
      Object.assign(patch, { to_emails: to.ok, cc_emails: cc.ok, body_text: text, snippet: text.slice(0, 200) });
      if (b.subject != null && th && isPending(th)) {
        const subject = String(b.subject).trim(); if (!subject) fail('Add a subject.');
        await db.from('threads').update({ subject }).eq('id', th.id);
      }
    }
    const { data: ok } = await db.from('messages').update(patch).eq('id', m.id).in('status', ['scheduled', 'failed']).select('id');
    if (!ok?.length) fail('Too late to change: it is already being sent.');
    if (m.request_id) {   // the request's reminders follow the same time and people
      const rq: any = {};
      if (patch.sent_at) Object.assign(rq, { send_at: patch.sent_at, status: 'scheduled', last_error: null });
      if (patch.to_emails) Object.assign(rq, { to_emails: patch.to_emails, cc_emails: patch.cc_emails });
      if (b.subject != null && th && isPending(th)) rq.subject = String(b.subject).trim();
      if (Object.keys(rq).length) await db.from('client_requests').update(rq).eq('id', m.request_id).in('status', ['scheduled', 'failed']);
    }
    if (th && patch.status === 'scheduled') await db.from('threads').update({ folder: 'scheduled' }).eq('id', th.id);
    return { updated: true };
  }
  if (action === 'send_now' || action === 'retry') {
    if (!['scheduled', 'failed'].includes(m.status)) fail('This email is already sent or being sent.');
    if (m.status === 'failed' && /stopped while sending/i.test(m.last_error || '') && !b.confirm) fail('Check Sent in Gmail first: this email may already have gone out. Then confirm to send it again.');
    const ok = await deliver(m.thread_id, { to: m.to_emails, cc: m.cc_emails, text: m.body_text, mode: m.mode || 'reply', existingId: m.id, userId });
    if (!ok) fail('This email is already being sent.');
    return { sent: true };
  }
  fail('Unknown action.');
}

export async function requestAction(requestId: string, action: string, b: any) {
  const db = supabaseAdmin();
  const now = new Date();
  const { data: req } = await db.from('client_requests').select('*').eq('id', requestId).maybeSingle();
  if (!req) fail('That request was not found.');
  const set = async (patch: any) => { const { error } = await db.from('client_requests').update(patch).eq('id', req.id); if (error) throw error; };
  switch (action) {
    case 'remind_now': {
      if (!['waiting', 'no_response', 'replied'].includes(req.status)) fail('Reminders can only be sent once the request has gone out.');
      const r = await sendReminder(db, req, now, { manual: true });
      if (r === 'complete') fail('Everything on this request is already ticked as received.');
      if (r === 'failed') fail('The reminder could not be sent. ' + ((await db.from('client_requests').select('last_error').eq('id', req.id).maybeSingle()).data?.last_error || ''));
      if (r === 'skipped') fail('A reminder is already being sent.');
      return { sent: true };
    }
    case 'stop': await set({ reminder_mode: 'off', next_reminder_at: null }); return { ok: true };
    case 'retry': {
      if (req.status !== 'failed') fail('This request has no problem to fix.');
      if (!req.sent_at) {   // the first email never went out
        const { data: first } = await db.from('messages').select('id').eq('request_id', req.id).in('status', ['failed', 'scheduled']).limit(1);
        if (!first?.length) fail('The first email was not found. Cancel this request and create it again.');
        await messageAction(first[0].id, 'retry', { confirm: b.confirm }, '');
        return { ok: true };
      }
      await set({ status: 'waiting', failures: 0, last_error: null, next_reminder_at: new Date(now.getTime() + 60_000).toISOString() });
      return { ok: true };
    }
    case 'resume': {
      if (!['waiting', 'no_response', 'replied'].includes(req.status)) fail('This request is not open.');
      const mode = MODES.includes(b.mode) && b.mode !== 'off' ? b.mode : (req.reminder_mode === 'off' ? 'gentle' : req.reminder_mode);
      const fresh = { ...req, reminder_mode: mode, max_reminders: Math.max(req.max_reminders, (req.reminders_sent || 0) + 1) };
      await set({ status: 'waiting', reminder_mode: mode, max_reminders: fresh.max_reminders, next_reminder_at: planNext(fresh, now, req.reminders_sent || 0, now)?.toISOString() || null });
      return { ok: true };
    }
    case 'complete': await set({ status: 'complete', next_reminder_at: null }); return { ok: true };
    case 'reopen': {
      await set({ status: 'waiting', next_reminder_at: req.reminder_mode === 'off' ? null : planNext(req, now, req.reminders_sent || 0, now)?.toISOString() || null });
      return { ok: true };
    }
    case 'cancel': {
      if (req.status === 'scheduled' || req.status === 'failed') {
        const { data: first } = await db.from('messages').select('id').eq('request_id', req.id).in('status', ['scheduled', 'failed']).limit(1);
        if (first?.length) await messageAction(first[0].id, 'cancel', {}, '');
      }
      await set({ status: 'cancelled', next_reminder_at: null });
      return { ok: true };
    }
  }
  fail('Unknown action.');
}

// A repeating request: first run on the next chosen day.
export async function createSeries(o: NewRequest & { name?: string; groupId?: string | null; day: number; time: string; dueDays: number; sendFirstNow?: boolean }) {
  const db = supabaseAdmin();
  const now = o.now || new Date();
  if (!isId(o.from)) fail('Pick the email ID to send from.');
  if (!o.subject?.trim()) fail('Add a subject.');
  if (!o.message?.trim()) fail('The message is empty.');
  const r = checkRequest({ ...o, due: null });
  const day = Math.round(Number(o.day)); if (!(day >= 1 && day <= 28)) fail('Pick a day between 1 and 28.');
  const time = /^([01]\d|2[0-3]):[0-5]\d$/.test(o.time || '') ? o.time : fail('Pick a time.');
  const dueDays = Math.round(Number(o.dueDays ?? 7)); if (!(dueDays >= 0 && dueDays <= 60)) fail('Due 0 to 60 days after sending.');
  await checkWatched(db, o.from);
  const groupId = isId(o.groupId) ? o.groupId : null, clientId = isId(o.clientId) ? o.clientId : null;
  if (!groupId && !clientId) fail('Pick the client or client group.');
  const to = parseEmails(o.to || []), cc = parseEmails(o.cc || []);
  if (to.bad.length || cc.bad.length) fail(`Check these addresses: ${[...to.bad, ...cc.bad].join(', ')}`);
  const { data: s, error } = await db.from('request_series').insert({
    name: (o.name || o.subject).trim().slice(0, 200), client_id: groupId ? null : clientId, group_id: groupId, mailbox_id: o.from,
    to_emails: groupId ? [] : to.ok, cc_emails: cc.ok, subject: o.subject.trim(), message: o.message.trim(), items: r.items,
    day_of_month: day, send_time: time, due_days: dueDays, reminder_mode: r.mode, reminder_every: r.every, max_reminders: r.max,
    stop_on_reply: o.stopOnReply !== false, follow_up: o.followUp || null, active: true,
    next_run_at: nextMonthlyRun(day, time, now).toISOString(), created_by: o.userId || null
  }).select('*').single();
  if (error) throw error;
  let first = null;
  if (o.sendFirstNow) {
    first = await runSeries(db, s, now);
    await db.from('request_series').update({ last_run_at: now.toISOString(), last_result: `${localDate(now)}: ${first.summary}` }).eq('id', s.id);
  }
  return { seriesId: s.id, nextRun: s.next_run_at, first };
}

// Turn an error into a message the team can act on.
export function errorReply(e: any): { error: string; status: number } {
  if (e instanceof UserError) return { error: e.message, status: 400 };
  if (e instanceof SentButNotSaved) return { error: e.message, status: 500 };
  const msg = String(e?.message || 'Something went wrong');
  if (/invalid_grant|No refresh token|not connected|mailbox_tokens/i.test(msg)) return { error: 'This email ID needs to be reconnected in Settings → Mailboxes before it can send.', status: 500 };
  if (/client_requests|request_series|client_request_items|request_id|sending_at/i.test(msg) && /does not exist|Could not find/i.test(msg)) return { error: 'Run the database update 20261218100000_scheduled_requests.sql in Supabase first.', status: 500 };
  return { error: msg, status: 500 };
}
