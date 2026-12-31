import { supabaseAdmin } from './supabase/server';
import { gmailFor, readMailboxCredential, type MailboxCredential, hdr, htmlToText, parseAddr, parseList, walk } from './gmail';
import { decodeEntities, looksAutomated } from './text';
import { domainOf, mailboxDomains, PUBLIC_DOMAINS } from './domains';
import { forwardedFromClient } from './forward';
import { KAARBON_HEADER } from './send';
import { realFiles } from './attachments';
import { ALERT_HEADER } from './sync-alerts';
import { canDeferIdlePoll, errorStatus, freshState, prepareStateForToken, getInitialDays, LIST_PAGE_SIZE, NEWEST_COUNT, NEWEST_QUERY, runMailboxBatch, type SyncResult } from './sync-engine';
import {
  acquireSyncLease, releaseSyncLease, acquireMailboxLease, releaseMailboxLease, loadSyncState, saveSyncState,
  readSetting, writeSetting, mailPrefs, lockMessage, loadSkipped, saveSkipped
} from './sync-store';

type DB = ReturnType<typeof supabaseAdmin>;

// Which client does a sender belong to? A person in Contacts, the client's own
// address, then the client's email domains (never a free provider like gmail.com).
export async function matchClient(db: DB, email?: string) {
  if (!email || !email.includes('@')) return null;
  const e = email.toLowerCase();
  const { data: c, error: contactsError } = await db.from('contacts').select('client_id').ilike('email', e).not('client_id', 'is', null).limit(1);
  if (contactsError) throw contactsError;
  if (c?.[0]?.client_id) return c[0].client_id;
  const { data: k, error: clientsError } = await db.from('clients').select('id').ilike('email', e).limit(1);
  if (clientsError) throw clientsError;
  if (k?.[0]?.id) return k[0].id;
  const d = domainOf(e);
  if (!d || PUBLIC_DOMAINS.has(d) || mailboxDomains().includes(d)) return null; // the firm's own domain never names a client
  const { data: byDomain, error: domainError } = await db.from('clients').select('id').contains('email_domains', [d]).order('name').limit(1);
  if (domainError) { if (domainError.code === '42703') return null; throw domainError; } // before the client-sorting migration
  return byDomain?.[0]?.id || null;
}

// Before the 20261217180000 migration the new columns do not exist yet: keep syncing without them.
export const missingColumn = (e: any) => e && (e.code === '42703' || e.code === 'PGRST204' || /column .* does not exist|Could not find the '.*' column/i.test(e.message || ''));


// Recompute the summary fields on a thread from its messages.
export async function refreshThread(db: DB, id: string, opts: { inbound?: boolean; strict?: boolean } = {}) {
  const cols = 'from_name,from_email,is_outbound,sent_at,snippet,body_text,attachments,status,to_emails';
  const read = (c: string) => db.from('messages').select(c).eq('thread_id', id).order('sent_at') as any;
  let { data: ms, error: messagesError }: { data: any[] | null; error: any } = await read(cols + ',fwd_from_email,fwd_from_name');
  if (messagesError && missingColumn(messagesError)) ({ data: ms, error: messagesError } = await read(cols));
  if (opts.strict && messagesError) throw messagesError;
  if (!ms?.length) return;
  // Only emails that actually went out (not scheduled, sending, failed or cancelled).
  const sent = ms.filter(x => !x.status || x.status === 'sent');
  const last = sent[sent.length - 1] || ms[ms.length - 1];
  const upd: any = {
    last_message_at: last.sent_at,
    snippet: (last.snippet || last.body_text || '').replace(/\s+/g, ' ').slice(0, 200),
    message_count: sent.length,
    has_attachments: ms.some(x => realFiles(x.attachments).length),
    has_outbound: ms.some(x => x.is_outbound && x.status === 'sent'),
    participants: Array.from(new Set(ms.map((x: any) => (x.is_outbound ? 'Me'
      : x.fwd_from_email ? `${x.fwd_from_name || x.fwd_from_email} via ${String(x.from_name || x.from_email).split(' ')[0]}`
      : x.from_name || x.from_email))))
  };
  // A conversation we started and nobody has answered yet: show who it went to.
  if (upd.participants.length === 1 && upd.participants[0] === 'Me' && ms[0]?.to_emails?.length) upd.participants = ['To: ' + ms[0].to_emails[0]];
  if (opts.inbound) {
    upd.unread = true;
    const { data: t, error: threadError } = await db.from('threads').select('folder').eq('id', id).single();
    if (opts.strict && threadError) throw threadError;
    if (t?.folder === 'cleared') upd.folder = 'inbox'; // a new reply brings a cleared conversation back to Triage
  }
  const { error: updateError } = await db.from('threads').update(upd).eq('id', id);
  if (opts.strict && updateError) throw updateError;
}

// Message-IDs from In-Reply-To / References headers.
export const refIds = (...hs: (string | undefined | null)[]) =>
  Array.from(new Set(hs.join(' ').match(/<[^<>\s]+>/g) || [])).slice(-20);

async function linkedThread(db: DB, mb: any, inReplyTo?: string, references?: string) {
  const ids = refIds(inReplyTo, references);
  if (!ids.length) return null;
  const { data, error } = await db.from('messages').select('thread_id, threads!inner(*)')
    .in('rfc_message_id', ids).eq('is_outbound', true).ilike('from_email', mb.email).neq('threads.mailbox_id', mb.id).limit(1);
  if (error) throw error;
  return (data?.[0] as any)?.threads || null;
}

async function alreadyShown(db: DB, mb: any, rfcId: string) {
  const { data, error } = await db.from('messages').select('thread_id, threads!inner(mailbox_id)').eq('rfc_message_id', rfcId).neq('threads.mailbox_id', mb.id).limit(5);
  if (error) throw error;
  for (const row of (data || []) as any[]) {
    const { data: box } = await db.from('mailboxes').select('sync_enabled').eq('id', row.threads.mailbox_id).maybeSingle();
    if (box && box.sync_enabled !== false) return true;
  }
  return false;
}

// Postgres cannot store the NUL character; one in a broken email would make saving fail.
const clean = <T,>(s: T): T => (typeof s === 'string' ? s.replace(/\u0000/g, '') as any : s);

// Labels of mail Kaarbon does not show. When one is removed (for example "Not spam"),
// the email becomes visible and is imported then.
const HIDDEN_LABELS = ['DRAFT', 'SPAM', 'TRASH', 'CHAT'];
export function visibleIds(records: any[] | null | undefined): string[] {
  const hidden = (labels: any) => (labels || []).some((l: string) => HIDDEN_LABELS.includes(l));
  return (records || []).flatMap((h: any) => [
    ...(h.messagesAdded || []).filter((a: any) => !hidden(a.message?.labelIds)),
    ...(h.labelsRemoved || []).filter((a: any) => hidden(a.labelIds) && !hidden(a.message?.labelIds))
  ].map((a: any) => a.message?.id).filter(Boolean));
}

type ImportOptions = {
  /** called when the email is deliberately not saved and never will be */
  skipped?: (id: string) => void;
  /** only one mailbox is switched on, so no other can be saving the same email */
  alone?: boolean;
};
export async function importMessage(gmail: any, mb: any, id: string, o: ImportOptions = {}) {
  const db = supabaseAdmin();
  const { data: exists, error: existsError } = await db.from('messages').select('id,thread_id').eq('gmail_message_id', id).maybeSingle();
  if (existsError) throw existsError;
  // Replaying a completed insertion is safe, including a prior summary-write failure.
  if (exists) { await refreshThread(db, exists.thread_id, { strict: true }); return false; }
  let m: any;
  try { m = (await gmail.users.messages.get({ userId: 'me', id, format: 'full' }, { timeout: 8000, retry: false })).data; }
  catch (e: any) { if (errorStatus(e) === 404) return false; throw e; }
  const L: string[] = m.labelIds || [];
  if (L.some(l => HIDDEN_LABELS.includes(l))) return false;

  const from = parseAddr(hdr(m, 'From'));
  const outbound = L.includes('SENT') || from.email === mb.email.toLowerCase();
  // Kaarbon's own "mailbox stopped syncing" email: do not show the Sent copy in Triage.
  if (outbound && hdr(m, ALERT_HEADER)) { o.skipped?.(id); return false; }
  const body = walk(m.payload);
  const text = body.text || htmlToText(body.html);
  const sentAt = new Date(Number(m.internalDate) || Date.now()).toISOString();
  const subject = clean(hdr(m, 'Subject')) || '(no subject)';
  const to = parseList(hdr(m, 'To'));
  const rfcId = hdr(m, 'Message-ID') || hdr(m, 'Message-Id');
  // Gmail's copy of an email Kaarbon itself sent: it is already on its conversation.
  const kid = (hdr(m, KAARBON_HEADER) || '').trim();
  if (/^[0-9a-f-]{36}$/i.test(kid)) {
    const { data: mine, error: mineError } = await db.from('messages').select('id, gmail_message_id').eq('id', kid).maybeSingle();
    if (mineError) throw mineError;
    if (mine) {
      if (!mine.gmail_message_id) await db.from('messages').update({ gmail_message_id: id }).eq('id', kid);
      else if (mine.gmail_message_id !== id) o.skipped?.(id);
      return false;
    }
  }
  // A teammate forwarded a client's email: the client is the real sender.
  const fwd = outbound ? null : forwardedFromClient({ fromEmail: from.email, subject, text, internal: [...mailboxDomains(), domainOf(mb.email)] });
  const who = fwd?.email || from.email;

  // From here until the email is saved, no other mailbox may be saving the same email.
  const unlock = rfcId && !o.alone ? await lockMessage(db, rfcId) : async () => {};
  try {
  let { data: th, error: lookupError } = await db.from('threads').select('*').eq('mailbox_id', mb.id).eq('gmail_thread_id', m.threadId).maybeSingle();
  if (lookupError) throw lookupError;
  const automated = !outbound && looksAutomated(from.email, {
    listUnsubscribe: hdr(m, 'List-Unsubscribe'), precedence: hdr(m, 'Precedence'), autoSubmitted: hdr(m, 'Auto-Submitted')
  });
  // The client replied to an email we sent from this mailbox on another mailbox's
  // conversation (e.g. replied as nikhar@ on an accounting@ email): keep it there.
  if (!th) th = await linkedThread(db, mb, hdr(m, 'In-Reply-To'), hdr(m, 'References'));
  // The very same email already arrived in another switched-on mailbox (the client
  // wrote to accounting@ and nikhar@ together): show it once, not twice.
  if (!th && rfcId && await alreadyShown(db, mb, rfcId)) { o.skipped?.(id); return false; }
  if (!th) {
    const client_id = await matchClient(db, outbound ? to[0] : who);
    // Settings → Mail: automatic mail in Triage (FYI tag) or Low priority; mail the team
    // sent straight from Gmail in Triage (already read, like Karbon) or only in Sent.
    const prefs = await mailPrefs(db);
    const folder = outbound ? (prefs.sentFromGmail === 'triage' ? 'inbox' : 'cleared')
      : automated && prefs.automated === 'low' ? 'low' : 'inbox';
    const ins = await db.from('threads').insert({
      mailbox_id: mb.id, gmail_thread_id: m.threadId, subject, client_id,
      folder, unread: !outbound, last_message_at: sentAt,
      labels: automated ? ['FYI'] : []
    }).select().single();
    if (ins.error && ins.error.code !== '23505') throw ins.error;
    th = ins.data;
    if (!th) {
      const existing = await db.from('threads').select('*').eq('mailbox_id', mb.id).eq('gmail_thread_id', m.threadId).single();
      if (existing.error) throw existing.error;
      th = existing.data;
    }
    if (!th) throw new Error('Unable to save Gmail conversation.');
  }

  // A reply from a known sender sorts an earlier unsorted conversation.
  if (!th.client_id && !outbound) {
    const cid = await matchClient(db, who);
    if (cid) { const { error: sortError } = await db.from('threads').update({ client_id: cid }).eq('id', th.id).is('client_id', null); if (sortError) throw sortError; th.client_id = cid; }
  }

  // The same email already on this conversation (e.g. a copy of our own reply that
  // was cc'd to this mailbox): do not show it twice.
  if (rfcId) {
    const { data: dup, error: dupError } = await db.from('messages').select('id').eq('thread_id', th.id).eq('rfc_message_id', rfcId).limit(1);
    if (dupError) throw dupError;
    if (dup?.length) { o.skipped?.(id); return false; }
  }
  const row: any = {
    thread_id: th.id, gmail_message_id: id, from_name: clean(from.name), from_email: clean(from.email),
    to_emails: to, cc_emails: parseList(hdr(m, 'Cc')), sent_at: sentAt,
    body_text: clean(text), body_html: clean(body.html) || null, snippet: clean(decodeEntities(m.snippet)),
    rfc_message_id: rfcId, is_outbound: outbound, attachments: body.att,
    ...(fwd ? { fwd_from_email: fwd.email, fwd_from_name: fwd.name } : {})
  };
  let { error } = await db.from('messages').insert(row);
  if (error && fwd && missingColumn(error)) {
    delete row.fwd_from_email; delete row.fwd_from_name;
    ({ error } = await db.from('messages').insert(row));
  }
  if (error) {
    if (error.code === '23505') { await refreshThread(db, th.id, { strict: true }); return false; }
    throw error;
  }
  await unlock();
  // A historical message should not reopen an already-cleared conversation.
  await refreshThread(db, th.id, { inbound: !outbound && (!th.last_message_at || sentAt >= th.last_message_at), strict: true });
  if (!outbound && th.client_id) await db.from('activity').insert({ client_id: th.client_id, thread_id: th.id, text: `Email received: ${subject}` });
  // A client (not a teammate) answered: a document request on this conversation stops chasing them.
  const internal = [...mailboxDomains(), domainOf(mb.email)];
  if (!outbound && !internal.includes(domainOf(from.email))) {
    try {
      const ob = await import('./outbox');
      const n = await ob.clientReplied(db, th.id, from.email, sentAt);
      if (!n && realFiles(body.att).length) await ob.clientSentElsewhere(db, th.id, th.client_id, from.email, subject);
    }
    catch (e: any) { console.error('request reply check failed', e?.message); }
  }
  return true;
  } finally { await unlock(); }
}

// Sync one mailbox. The caller must hold that mailbox's lease (see withMailboxLease).
// Quick runs prioritize new mail, then help the resumable import within their deadline.
// Gmail quota units Kaarbon may use per mailbox per minute (Google's limit is 6,000).
// Only raise it if Google has raised your project's per-user limit.
function unitsPerMinute() {
  const n = Number(process.env.GMAIL_SYNC_UNITS_PER_MINUTE);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

// `boxes`: ids of all switched-on mailboxes.
async function syncMailbox(mb: any, deadline: number, opts: { quick?: boolean; boxes: string[]; idlePolling?: boolean }): Promise<SyncResult> {
  const db = supabaseAdmin();
  const boxes = [...opts.boxes].sort().join(',');
  let skipped: Set<string> | null = null, skippedChanged = false;
  const newlySkipped = new Set<string>();
  const readSkipped = async () => skipped || (skipped = await loadSkipped(db, mb.id, boxes));
  let credential: MailboxCredential | null = null;
  let gmail: Promise<Awaited<ReturnType<typeof gmailFor>>> | undefined;
  function client() {
    return gmail ||= gmailFor(mb.id, credential);
  }
  const options = { timeout: 8000, retry: false };
  const history = async (startHistoryId: string, pageToken: string | null) => {
    const r = await (await client()).users.history.list({
      userId: 'me', startHistoryId, historyTypes: ['messageAdded', 'labelRemoved'], maxResults: 500, pageToken: pageToken || undefined
    }, options);
    return {
      ids: visibleIds(r.data.history),
      nextPageToken: r.data.nextPageToken, historyId: r.data.historyId
    };
  };
  const search = async (q: string, pageToken: string | null) => {
    const r = await (await client()).users.messages.list({ userId: 'me', q, maxResults: LIST_PAGE_SIZE, pageToken: pageToken || undefined }, options);
    return { ids: (r.data.messages || []).map((x: any) => x.id), nextPageToken: r.data.nextPageToken };
  };
  const days = getInitialDays(process.env.INITIAL_SYNC_DAYS);
  // This function already holds a mailbox lease. Read the same checkpoint and
  // atomic credential snapshot as before, then only skip a proven idle poll.
  const [saved, snapshot] = await Promise.all([
    loadSyncState(db, mb.id),
    readMailboxCredential(mb.id, db)
  ]);
  credential = snapshot;
  if (opts.idlePolling && !opts.quick && canDeferIdlePoll(saved, mb, snapshot?.updated_at,
      !!process.env.GMAIL_PUBSUB_TOPIC && !!process.env.GMAIL_PUSH_TOKEN, Date.now(), days)) {
    return { status: 'complete', imported: 0, checked: false } as SyncResult;
  }
  const result = await runMailboxBatch(mb, {
    now: Date.now,
    load: async () => {
      if (!snapshot?.updated_at) return saved;
      const current = saved || freshState(mb);
      const prepared = prepareStateForToken(current, snapshot.updated_at, mb.last_checked_at || mb.last_synced_at, mb.last_error);
      if (prepared !== current) await saveSyncState(db, mb.id, prepared);
      return prepared;
    },
    save: state => saveSyncState(db, mb.id, state),
    profile: async () => (await (await client()).users.getProfile({ userId: 'me' }, options)).data.historyId,
    list: async state => state.mode === 'initial' ? search(state.query!, state.pageToken) : history(state.baseHistoryId!, state.pageToken),
    listHistory: history,
    listQuery: search,
    listNewest: async () => {
      const r = await (await client()).users.messages.list({ userId: 'me', q: NEWEST_QUERY, maxResults: NEWEST_COUNT }, options);
      return (r.data.messages || []).map((x: any) => x.id);
    },
    known: async ids => {
      const have = new Set<string>();
      for (let i = 0; i < ids.length; i += 200) {   // short enough for one database request
        const { data, error } = await db.from('messages').select('gmail_message_id').in('gmail_message_id', ids.slice(i, i + 200));
        if (error) throw error;
        (data || []).forEach((x: any) => have.add(x.gmail_message_id));
      }
      if (have.size < ids.length) {
        const skip = await readSkipped();
        ids.forEach(id => { if (skip.has(id) || newlySkipped.has(id)) have.add(id); });
      }
      return have;
    },
    importOne: async id => importMessage(await client(), mb, id, {
      alone: opts.boxes.length < 2, skipped: x => { newlySkipped.add(x); skippedChanged = true; }
    }),
    complete: async historyId => {
      const { error } = await db.from('mailboxes').update({
        history_id: historyId, last_synced_at: new Date().toISOString(), last_error: null
      }).eq('id', mb.id);
      if (error) throw error;
    }
  }, deadline, days, { quick: !!opts.quick, unitsPerMinute: unitsPerMinute() });
  if (skippedChanged) {
    try { const all = await readSkipped(); newlySkipped.forEach(x => all.add(x)); await saveSkipped(db, mb.id, boxes, all); }
    catch (e: any) { console.error('could not remember skipped mail', e?.message); }
  }

  // What Settings shows: when Kaarbon last reached Gmail, and what it is busy with.
  const patch: any = {};
  if (result.checked) patch.last_checked_at = new Date().toISOString();
  if (result.status === 'complete' || result.status === 'pending' || result.status === 'backoff') patch.sync_note = result.note || null;
  // A waiting retry must not overwrite a previous useful error with a generic one.
  if (result.status === 'backoff' && result.message && !result.message.startsWith('Waiting')) patch.last_error = `Sync paused: ${result.message}`;
  else if (result.status === 'error') patch.last_error = result.message;
  if (result.status === 'error' && /invalid_grant/i.test(result.message || '')) {
    const latest = await readMailboxCredential(mb.id, db);
    const replaced = !!latest && (latest.updated_at !== credential?.updated_at || latest.refresh_token !== credential?.refresh_token);
    console.warn('gmail sync auth rejected', JSON.stringify({
      revision: credential?.updated_at || null, latestRevision: latest?.updated_at || null,
      replaced, code: (result.message || '').match(/\(Google: ([a-z_0-9:]+)\)/)?.[1] || 'invalid_grant'
    }));
    if (replaced) {
      // The next run will use the new credential; never display an error from
      // the old one as if that new authorization had failed.
      delete patch.last_error;
      result.status = 'pending';
      delete result.message;
    }
  }
  else if (!result.retrying && (result.status === 'pending' || result.status === 'complete') && (result.checked || (result.processed || 0) > 0)) patch.last_error = null;
  if (Object.keys(patch).length) {
    let { error } = await db.from('mailboxes').update(patch).eq('id', mb.id);
    if (error && missingColumn(error)) {   // before the 20261221100000 database update
      delete patch.last_checked_at; delete patch.sync_note;
      ({ error } = Object.keys(patch).length ? await db.from('mailboxes').update(patch).eq('id', mb.id) : { error: null });
    }
    if (error) throw error;
  }
  return result;
}

// Run work on one mailbox only if no other run holds it.
export async function withMailboxLease<T>(mailboxId: string, work: () => Promise<T>): Promise<T | null> {
  const db = supabaseAdmin();
  const lease = await acquireMailboxLease(db, mailboxId);
  if (!lease) return null;
  try { return await work(); }
  finally {
    try { await releaseMailboxLease(db, mailboxId, lease); }
    catch (e: any) { console.error('Could not release mailbox lease (it will expire)', e?.message); }
  }
}

// Check for new mail right now (Triage opened, Gmail push). At most once every
// `minGapMs` per mailbox for the whole team, never overlapping another run.
export async function quickSync(o: { mailboxIds?: string[]; emails?: string[]; seconds?: number; minGapMs?: number } = {}) {
  const db = supabaseAdmin();
  const started = Date.now();
  const deadline = started + (o.seconds || 22) * 1000;
  const { data: mbs, error } = await db.from('mailboxes').select('*').order('position', { ascending: true });
  if (error) throw error;
  const minGap = o.minGapMs ?? 30_000;
  const on = (mbs || []).filter((m: any) => m.sync_enabled !== false);
  const boxes = on.map((m: any) => m.id);
  const wanted = on.filter((m: any) => (!o.mailboxIds || o.mailboxIds.includes(m.id))
    && (!o.emails || o.emails.includes(String(m.email).toLowerCase())));
  const out: Record<string, any> = {};
  // Check the stalest mailbox first so a large mailbox cannot always take
  // the entire quick-check window. Keep imports across mailboxes ordered
  // (shared RFC Message-IDs are deduplicated across connected mailboxes).
  wanted.sort((a: any, b: any) => (Date.parse(a.last_checked_at || '') || 0) - (Date.parse(b.last_checked_at || '') || 0));
  for (const mb of wanted) {
    if (Date.now() + 12_000 >= deadline) break;
    const last = Date.parse(mb.last_checked_at || '') || 0;
    if (Date.now() - last < minGap) { out[mb.email] = 'fresh'; continue; }
    try {
      const r = await withMailboxLease(mb.id, () => syncMailbox(mb, deadline, { quick: true, boxes }));
      out[mb.email] = r ? { status: r.status, imported: r.imported, checked: r.checked } : 'busy';
    } catch (e: any) { out[mb.email] = { status: 'error', message: String(e?.message || e).slice(0, 200) }; }
  }
  return out;
}

// Every entry point uses this leased, bounded tick. The lease also prevents two
// overlapping cron/manual runs from sending the same scheduled email concurrently.
export async function runTick(options: { idlePolling?: boolean } = {}) {
  const db = supabaseAdmin();
  const started = Date.now();
  const deadline = started + 45_000; // leave headroom under Vercel's 60s limit
  const out: any = { woke: 0, sent: 0, synced: {}, mailboxes: {}, busy: false };
  const lease = await acquireSyncLease(db);
  if (!lease) return { ...out, busy: true };
  try {
    const now = new Date().toISOString();
    const { data: woke, error: wakeError } = await db.from('threads').update({ folder: 'inbox', unread: true, snooze_until: null })
      .eq('folder', 'later').lte('snooze_until', now).select('id');
    if (wakeError) console.error('snooze wake failed', wakeError.message);
    else out.woke = woke?.length || 0;

    // Monthly requests, then emails due to go out, then reminders. Leave time for mailbox sync.
    const outbox = await import('./outbox');
    const sendUntil = started + 25_000;
    try { out.series = await outbox.runDueSeries(db, new Date(), sendUntil); } catch (e: any) { console.error('monthly requests failed', e?.message); }
    try { const due = await outbox.sendDue(db, new Date(), sendUntil); out.sent = due.sent; out.failed = due.failed; }
    catch (e: any) { console.error('scheduled outbox failed', e?.message); }
    try { Object.assign(out, await outbox.sendReminders(db, new Date(), sendUntil)); } catch (e: any) { console.error('reminders failed', e?.message); }

    const { data: mbs, error: mailboxesError } = await db.from('mailboxes').select('*').order('id');
    if (mailboxesError) throw mailboxesError;
    // Mailboxes switched off in Settings are not synced (missing column = on, before the migration).
    const all = (mbs || []).filter((m: any) => m.sync_enabled !== false);
    const cursor = await readSetting(db, 'gmail_sync:mailbox_cursor');
    const pos = cursor ? all.findIndex(m => m.id === cursor) : -1;
    const ordered = [...all.slice(pos + 1), ...all.slice(0, pos + 1)];
    // Round-robin when several mailboxes compete for a serverless runtime budget.
    for (const mb of ordered) {
      if (Date.now() + 10_000 >= deadline) break;
      try {
        const result = await withMailboxLease(mb.id, () => syncMailbox(mb, deadline, { boxes: all.map((m: any) => m.id), idlePolling: options.idlePolling }));
        if (!result) { out.mailboxes[mb.email] = { status: 'busy', imported: 0 }; continue; }
        out.synced[mb.email] = result.imported;
        out.mailboxes[mb.email] = result;
      } catch (e: any) {
        out.synced[mb.email] = 'error';
        out.mailboxes[mb.email] = { status: 'error', imported: 0 };
        await db.from('mailboxes').update({ last_error: String(e?.message || e).slice(0, 500) }).eq('id', mb.id);
      }
      await writeSetting(db, 'gmail_sync:mailbox_cursor', mb.id);
    }
    out.remaining = Math.max(0, all.length - Object.keys(out.mailboxes).length);
    // Gmail push (optional): keep each mailbox's watch alive. Never blocks syncing.
    try { out.push = await (await import('./gmail-push')).renewWatches(db); } catch (e: any) { console.error('gmail push renewal failed', e?.message); }
    // Tell an admin (optional) when a mailbox has stopped syncing. Never blocks syncing.
    try { out.alerts = await (await import('./sync-alerts')).checkMailboxes(db); } catch (e: any) { console.error('sync alert failed', e?.message); }
    return out;
  } finally {
    try { await releaseSyncLease(db, lease); }
    catch (e: any) { console.error('Could not release synchronization lease (it will expire)', e?.message); }
  }
}
