// New emails, send later, document requests, reminders and monthly requests,
// run end to end against an in-memory database and fake Gmail accounts.
import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
register('./helpers/loader.mjs', import.meta.url);
process.env.ALLOWED_DOMAIN = 'gatpsolutions.com';

const { importMessage } = await import('../lib/sync.ts');
const ob = await import('../lib/outbox.ts');
const { localDate } = await import('../lib/requests.ts');

const ACC = '00000000-0000-4000-8000-0000000000a1', NIK = '00000000-0000-4000-8000-0000000000a2';
const RUTIK = '00000000-0000-4000-8000-0000000000b1', MEERA = '00000000-0000-4000-8000-0000000000b2';
const ELD = '00000000-0000-4000-8000-0000000000c1', NOVA = '00000000-0000-4000-8000-0000000000c2', ZEN = '00000000-0000-4000-8000-0000000000c3';
const GRP = '00000000-0000-4000-8000-0000000000d1';
const ist = (s) => new Date(s + '+05:30');
const later = () => Date.now() + 60_000;
const b64 = s => Buffer.from(s).toString('base64url');
const gm = (o) => ({
  id: o.id, threadId: o.thread, labelIds: o.labels || ['INBOX'], internalDate: String(o.at || Date.now()), snippet: o.text.slice(0, 60),
  payload: { mimeType: 'text/plain', body: { data: b64(o.text) }, headers: Object.entries({ From: o.from, To: o.to || '', Subject: o.subject, 'Message-ID': o.rfc, ...(o.headers || {}) }).map(([name, value]) => ({ name, value })) }
});

function world() {
  globalThis.__tables = {
    mailboxes: [{ id: ACC, email: 'accounting@gatpsolutions.com', display_name: 'Gatp Accounting', sync_enabled: true }, { id: NIK, email: 'nikhar@gatpsolutions.com', display_name: 'Nikhar Jain', sync_enabled: true }],
    clients: [
      { id: ELD, name: 'Eldersberg Pvt Ltd', email: 'accounts@eldersberg.com', email_domains: ['eldersberg.com'] },
      { id: NOVA, name: 'Nova Logistics', email: null, email_domains: [] },
      { id: ZEN, name: 'Zenith Pharma', email: null, email_domains: [] }
    ],
    contacts: [{ id: 'p1', name: 'Meera Kapoor', email: 'meera@nova.in', client_id: NOVA }],
    client_group_members: [{ group_id: GRP, client_id: ELD }, { group_id: GRP, client_id: NOVA }, { group_id: GRP, client_id: ZEN }],
    threads: [], messages: [], activity: [], client_requests: [], client_request_items: [], request_series: []
  };
  globalThis.__columns = null;
  const boxes = { [ACC]: new Map(), [NIK]: new Map() };
  const sent = [];
  let k = 0, failNext = 0;
  globalThis.__gmail = (mb) => boxes[mb] && {
    users: { messages: {
      get: async ({ id, format }) => {
        const m = boxes[mb].get(id);
        if (!m) throw Object.assign(new Error('nf'), { code: 404 });
        return { data: format === 'metadata' ? { payload: { headers: m.payload.headers.filter(h => h.name === 'Message-ID') } } : m };
      },
      send: async ({ requestBody }) => {
        if (failNext > 0) { failNext--; throw new Error('Gmail is unavailable'); }
        const raw = Buffer.from(requestBody.raw, 'base64url').toString();
        const id = 'out' + (++k), threadId = requestBody.threadId || 'gt' + k;
        const rfc = `<${id}@mail.gmail.com>`;
        const head = Object.fromEntries(raw.split('\r\n\r\n')[0].split('\r\n').map(l => [l.slice(0, l.indexOf(':')), l.slice(l.indexOf(':') + 2)]));
        boxes[mb].set(id, gm({ id, thread: threadId, labels: ['SENT'], from: head.From, to: head.To, subject: head.Subject, rfc, text: 'x', headers: { 'X-Kaarbon-Message': head['X-Kaarbon-Message'] } }));
        sent.push({ mb, threadId, raw, id, rfc, head, body: Buffer.from(raw.split('\r\n\r\n')[1].replace(/\r\n/g, ''), 'base64').toString() });
        return { data: { id, threadId } };
      }
    } }
  };
  const arrive = (mb, msg) => { boxes[mb].set(msg.id, msg); return importMessage(globalThis.__gmail(mb), globalThis.__tables.mailboxes.find(m => m.id === mb), msg.id); };
  return { T: globalThis.__tables, sent, arrive, failGmail: (n = 1) => { failNext = n; } };
}

test('new email sent now: own Gmail thread, no "Re:", client found, Sent copy not duplicated, client answer lands in it', async () => {
  const w = world();
  const { threadId } = await ob.composeEmail({ userId: RUTIK, from: ACC, to: ['Ravi <ravi@eldersberg.com>'], cc: ['nikhar@gatpsolutions.com'], subject: 'Audit dates', body: 'Dear Ravi,\nPlease confirm the audit dates.' });
  const th = w.T.threads.find(t => t.id === threadId);
  const s = w.sent[0];
  assert.equal(w.sent.length, 1);
  assert.equal(s.head.Subject, 'Audit dates');
  assert.equal(s.head['In-Reply-To'], undefined);
  assert.equal(s.head.To, 'ravi@eldersberg.com');
  assert.equal(s.head.Cc, 'nikhar@gatpsolutions.com');
  assert.equal(s.threadId, 'gt1');
  assert.equal(th.gmail_thread_id, 'gt1', 'the conversation now knows its Gmail thread');
  assert.equal(th.client_id, ELD);
  assert.equal(th.folder, 'cleared');
  assert.equal(th.has_outbound, true);
  assert.deepEqual(th.participants, ['To: ravi@eldersberg.com']);
  const m = w.T.messages[0];
  assert.equal(m.status, 'sent'); assert.equal(m.mode, 'new'); assert.equal(m.created_by, RUTIK); assert.equal(m.gmail_message_id, 'out1');
  assert.equal(s.head['X-Kaarbon-Message'], m.id);
  // the sync sees Gmail's Sent copy: skipped
  assert.equal(await w.arrive(ACC, globalThis.__gmail(ACC) && (await globalThis.__gmail(ACC).users.messages.get({ id: 'out1' })).data), false);
  assert.equal(w.T.threads.length, 1);
  assert.equal(w.T.messages.length, 1);
  // the client answers in the same Gmail thread
  assert.equal(await w.arrive(ACC, gm({ id: 'in1', thread: 'gt1', from: 'Ravi <ravi@eldersberg.com>', to: 'accounting@gatpsolutions.com', subject: 'Re: Audit dates', rfc: '<r1@eld>', text: 'Fine', headers: { 'In-Reply-To': s.rfc } })), true);
  assert.equal(w.T.threads.length, 1);
  assert.equal(th.folder, 'inbox');
  assert.equal(th.unread, true);
});

test('Gmail refuses a send-now email: nothing is left behind and the error comes back', async () => {
  const w = world(); w.failGmail();
  await assert.rejects(ob.composeEmail({ userId: RUTIK, from: ACC, to: ['a@b.com'], subject: 'Hi', body: 'x' }), /unavailable/);
  assert.equal(w.T.threads.length, 0);
  assert.equal(w.T.messages.length, 0);
});

test('input checks', async () => {
  world();
  const base = { userId: RUTIK, from: ACC, to: ['a@b.com'], subject: 'Hi', body: 'x' };
  await assert.rejects(ob.composeEmail({ ...base, to: ['nope'] }), /Check these addresses: nope/);
  await assert.rejects(ob.composeEmail({ ...base, to: [] }), /at least one recipient/);
  await assert.rejects(ob.composeEmail({ ...base, subject: ' ' }), /subject/);
  await assert.rejects(ob.composeEmail({ ...base, body: '' }), /empty/);
  await assert.rejects(ob.composeEmail({ ...base, at: new Date(Date.now() - 1000) }), /at least a minute/);
  await assert.rejects(ob.composeEmail({ ...base, from: '00000000-0000-4000-8000-000000000999' }), /no longer connected/);
  await assert.rejects(ob.createRequest({ ...base, message: 'x', items: [' '] }), /at least one document/);
  await assert.rejects(ob.createRequest({ ...base, message: 'x', items: ['a'], due: '2020-01-01' }), /due date is before/);
  await assert.rejects(ob.createRequest({ ...base, message: 'x', items: ['a'], reminderMode: 'custom', reminderEvery: 0 }), /1 to 30 days/);
});

test('send later: waits for its time, goes out exactly once, even if the timer runs twice at once', async () => {
  const w = world();
  const at = new Date(Date.now() + 3_600_000);
  const { threadId } = await ob.composeEmail({ userId: RUTIK, from: NIK, to: ['meera@nova.in'], subject: 'TDS', body: 'Hello', at });
  const th = w.T.threads.find(t => t.id === threadId);
  assert.equal(th.folder, 'scheduled');
  assert.equal(w.T.messages[0].status, 'scheduled');
  assert.equal((await ob.sendDue(globalThis.__tables && (await import('../tests/helpers/fake-server.mjs')).supabaseAdmin(), new Date(), later())).sent, 0);
  assert.equal(w.sent.length, 0);
  const db = (await import('../tests/helpers/fake-server.mjs')).supabaseAdmin();
  const when = new Date(at.getTime() + 1000);
  const [a, b] = await Promise.all([ob.sendDue(db, when, later()), ob.sendDue(db, when, later())]);
  assert.equal(a.sent + b.sent, 1);
  assert.equal(w.sent.length, 1, 'one email, not two');
  assert.equal(w.sent[0].mb, NIK);
  assert.equal(w.T.messages[0].status, 'sent');
  assert.equal(th.folder, 'cleared');
  assert.equal(th.client_id, NOVA, 'matched through the contact');
});

test('a scheduled email that fails stays visible, is not retried by itself, and can be retried, rescheduled or cancelled', async () => {
  const w = world();
  const db = (await import('../tests/helpers/fake-server.mjs')).supabaseAdmin();
  const at = new Date(Date.now() + 3_600_000);
  const { threadId } = await ob.composeEmail({ userId: RUTIK, from: ACC, to: ['ravi@eldersberg.com'], subject: 'Hi', body: 'x', at });
  const m = w.T.messages[0];
  w.failGmail();
  const r = await ob.sendDue(db, new Date(at.getTime() + 1), later());
  assert.equal(r.failed, 1);
  assert.equal(m.status, 'failed');
  assert.match(m.last_error, /unavailable/);
  await ob.sendDue(db, new Date(at.getTime() + 600_000), later());
  assert.equal(w.sent.length, 0, 'failed emails are never resent on their own');
  await ob.messageAction(m.id, 'retry', {}, RUTIK);
  assert.equal(m.status, 'sent');
  assert.equal(w.sent.length, 1);
  await assert.rejects(ob.messageAction(m.id, 'cancel', {}, RUTIK), /Too late/);
  // reschedule and cancel another
  const two = await ob.composeEmail({ userId: RUTIK, from: ACC, to: ['ravi@eldersberg.com'], subject: 'Two', body: 'y', at });
  const m2 = w.T.messages.find(x => x.thread_id === two.threadId);
  await ob.messageAction(m2.id, 'reschedule', { at: new Date(Date.now() + 7_200_000).toISOString() }, RUTIK);
  assert.equal(m2.status, 'scheduled');
  await ob.messageAction(m2.id, 'edit', { to: 'meera@nova.in', body: 'Changed', subject: 'Two (edited)' }, RUTIK);
  assert.deepEqual(m2.to_emails, ['meera@nova.in']);
  assert.equal(w.T.threads.find(t => t.id === two.threadId).subject, 'Two (edited)');
  await assert.rejects(ob.messageAction(m2.id, 'reschedule', { at: new Date(Date.now() - 1000).toISOString() }, RUTIK), /at least a minute/);
  const res = await ob.messageAction(m2.id, 'cancel', {}, RUTIK);
  assert.equal(res.threadGone, true);
  assert.equal(w.T.threads.some(t => t.id === two.threadId), false);
  assert.equal(threadId && w.T.threads.some(t => t.id === threadId), true);
});

test('stopped mid-send: marked failed with a warning; resending needs confirmation', async () => {
  const w = world();
  const db = (await import('../tests/helpers/fake-server.mjs')).supabaseAdmin();
  const at = new Date(Date.now() + 120_000);
  await ob.composeEmail({ userId: RUTIK, from: ACC, to: ['ravi@eldersberg.com'], subject: 'Hi', body: 'x', at });
  const m = w.T.messages[0];
  Object.assign(m, { status: 'sending', sending_at: new Date(Date.now() - 20 * 60_000).toISOString() });
  await ob.sendDue(db, new Date(), later());
  assert.equal(m.status, 'failed');
  assert.match(m.last_error, /Check Sent in Gmail/);
  await assert.rejects(ob.messageAction(m.id, 'send_now', {}, RUTIK), /may already have gone out/);
  await ob.messageAction(m.id, 'send_now', { confirm: true }, RUTIK);
  assert.equal(m.status, 'sent');
});

test('document request: email lists items, reminders follow the plan, list only what is missing, stop when complete', async () => {
  const w = world();
  const db = (await import('../tests/helpers/fake-server.mjs')).supabaseAdmin();
  const now = new Date();
  const due = localDate(new Date(now.getTime() + 10 * 86_400_000));
  const { requestId, threadId } = await ob.createRequest({ userId: RUTIK, from: ACC, to: ['ravi@eldersberg.com'], subject: 'GST documents', message: 'Dear Ravi,', items: ['Sales invoices', 'Bank statement'], due, reminderMode: 'urgent', followUp: MEERA });
  const req = w.T.client_requests.find(r => r.id === requestId);
  assert.match(w.sent[0].body, /Please send:\n1\. Sales invoices\n2\. Bank statement/);
  assert.match(w.sent[0].body, /Due by:/);
  assert.equal(req.status, 'waiting');
  assert.equal(req.thread_id, threadId);
  assert.equal(req.client_id, ELD);
  assert.ok(req.next_reminder_at > now.toISOString());
  // not yet due: nothing
  assert.equal((await ob.sendReminders(db, now, later())).reminded, 0);
  const t1 = new Date(req.next_reminder_at);
  assert.equal((await ob.sendReminders(db, t1, later())).reminded, 1);
  const r1 = w.sent[1];
  assert.equal(r1.head.Subject, 'Re: GST documents');
  assert.equal(r1.head['In-Reply-To'], w.sent[0].rfc);
  assert.match(r1.body, /• Sales invoices\n• Bank statement/);
  assert.equal(req.reminders_sent, 1);
  // running again at the same moment sends nothing more
  assert.equal((await ob.sendReminders(db, t1, later())).reminded, 0);
  // one item received
  w.T.client_request_items.find(i => i.title === 'Sales invoices').done = true;
  const t2 = new Date(req.next_reminder_at);
  await ob.sendReminders(db, t2, later());
  assert.doesNotMatch(w.sent[2].body, /Sales invoices/);
  assert.match(w.sent[2].body, /• Bank statement/);
  // everything received: the next run completes it without emailing
  w.T.client_request_items.forEach(i => (i.done = true));
  await ob.sendReminders(db, new Date(req.next_reminder_at), later());
  assert.equal(w.sent.length, 3);
  assert.equal(req.status, 'complete');
});

test('the client replies: reminders stop and the conversation is assigned back; a teammate reply does not count', async () => {
  const w = world();
  const db = (await import('../tests/helpers/fake-server.mjs')).supabaseAdmin();
  const { requestId, threadId } = await ob.createRequest({ userId: RUTIK, from: ACC, to: ['ravi@eldersberg.com'], subject: 'Docs', message: 'Hi', items: ['Bank statement'], reminderMode: 'urgent' });
  const req = w.T.client_requests.find(r => r.id === requestId);
  const th = w.T.threads.find(t => t.id === threadId);
  const g = th.gmail_thread_id;
  await w.arrive(ACC, gm({ id: 'tm1', thread: g, from: 'Nikhar <nikhar@gatpsolutions.com>', subject: 'Re: Docs', rfc: '<tm1@g>', text: 'chasing', at: Date.now() + 1000 }));
  assert.equal(req.status, 'waiting', 'a teammate is not the client');
  await w.arrive(ACC, gm({ id: 'c1', thread: g, from: 'Ravi <ravi@eldersberg.com>', subject: 'Re: Docs', rfc: '<c1@e>', text: 'Attached', at: Date.now() + 2000 }));
  assert.equal(req.status, 'replied');
  assert.equal(req.next_reminder_at, null);
  assert.equal(th.assignee, RUTIK);
  assert.equal(th.folder, 'inbox');
  assert.equal((await ob.sendReminders(db, new Date(Date.now() + 10 * 86_400_000), later())).reminded, 0);
  assert.equal(w.sent.length, 1);
  // keep chasing even after a reply, when asked to
  const two = await ob.createRequest({ userId: RUTIK, from: ACC, to: ['ravi@eldersberg.com'], subject: 'More docs', message: 'Hi', items: ['PAN'], reminderMode: 'urgent', stopOnReply: false });
  const req2 = w.T.client_requests.find(r => r.id === two.requestId);
  const g2 = w.T.threads.find(t => t.id === two.threadId).gmail_thread_id;
  await w.arrive(ACC, gm({ id: 'c2', thread: g2, from: 'Ravi <ravi@eldersberg.com>', subject: 'Re: More docs', rfc: '<c2@e>', text: 'Will send', at: Date.now() + 3000 }));
  assert.equal(req2.status, 'waiting');
  assert.ok(req2.replied_at);
});

test('no answer after the last reminder: marked "no response" and assigned to the follow-up person', async () => {
  const w = world();
  const db = (await import('../tests/helpers/fake-server.mjs')).supabaseAdmin();
  const { requestId, threadId } = await ob.createRequest({ userId: RUTIK, from: ACC, to: ['ravi@eldersberg.com'], subject: 'Docs', message: 'Hi', items: ['X'], reminderMode: 'urgent', maxReminders: 2, followUp: MEERA });
  const req = w.T.client_requests.find(r => r.id === requestId);
  for (let i = 0; i < 2; i++) await ob.sendReminders(db, new Date(req.next_reminder_at), later());
  assert.equal(req.reminders_sent, 2);
  assert.match(w.sent[2].body, /friendly reminder/);
  assert.equal(req.status, 'waiting');
  const r = await ob.sendReminders(db, new Date(req.next_reminder_at), later());
  assert.equal(r.noResponse, 1);
  assert.equal(req.status, 'no_response');
  assert.equal(w.sent.length, 3, 'no sixth email');
  const th = w.T.threads.find(t => t.id === threadId);
  assert.equal(th.assignee, MEERA);
  assert.equal(th.folder, 'inbox');
  // a reminder by hand reopens it
  await ob.requestAction(requestId, 'remind_now', {});
  assert.equal(req.status, 'waiting');
  assert.equal(w.sent.length, 4);
});

test('a reminder Gmail refuses is retried, and after 3 failures the request is flagged', async () => {
  const w = world();
  const db = (await import('../tests/helpers/fake-server.mjs')).supabaseAdmin();
  const { requestId } = await ob.createRequest({ userId: RUTIK, from: ACC, to: ['ravi@eldersberg.com'], subject: 'Docs', message: 'Hi', items: ['X'], reminderMode: 'urgent' });
  const req = w.T.client_requests.find(r => r.id === requestId);
  w.failGmail(3);
  for (let i = 0; i < 3; i++) await ob.sendReminders(db, new Date(req.next_reminder_at || Date.now()), later());
  assert.equal(req.reminders_sent, 0, 'a failed reminder does not count');
  assert.equal(req.status, 'failed');
  assert.match(req.last_error, /unavailable/);
});

test('scheduled request: cancelling it cancels the email too', async () => {
  const w = world();
  const { requestId, threadId } = await ob.createRequest({ userId: RUTIK, from: ACC, to: ['ravi@eldersberg.com'], subject: 'Docs', message: 'Hi', items: ['X'], at: new Date(Date.now() + 3_600_000) });
  const req = w.T.client_requests.find(r => r.id === requestId);
  assert.equal(req.status, 'scheduled');
  await ob.requestAction(requestId, 'cancel', {});
  assert.equal(req.status, 'cancelled');
  assert.equal(w.T.threads.some(t => t.id === threadId), false);
  assert.equal(w.T.messages.length, 0);
});

test('monthly request to a client group: one per client, names filled in, skipped clients reported, never twice', async () => {
  const w = world();
  const db = (await import('../tests/helpers/fake-server.mjs')).supabaseAdmin();
  const now = ist('2027-01-01T09:00');
  const s = await ob.createSeries({ userId: RUTIK, from: ACC, groupId: GRP, subject: 'GST documents for {last_month} – {client}', message: 'Dear {contact},', items: ['Sales register'], day: 1, time: '10:00', dueDays: 7, reminderMode: 'gentle', now });
  const series = w.T.request_series[0];
  assert.equal(new Date(s.nextRun).toISOString(), ist('2027-01-01T10:00').toISOString());
  const at = ist('2027-01-01T10:02');
  const [a, b] = await Promise.all([ob.runDueSeries(db, at, later()), ob.runDueSeries(db, at, later())]);
  assert.equal(a + b, 1, 'the month runs once');
  const reqs = w.T.client_requests;
  assert.equal(reqs.length, 2);
  assert.deepEqual(reqs.map(r => r.subject).sort(), ['GST documents for December 2026 – Eldersberg Pvt Ltd', 'GST documents for December 2026 – Nova Logistics']);
  assert.deepEqual(reqs.find(r => r.client_id === NOVA).to_emails, ['meera@nova.in']);
  assert.equal(reqs.find(r => r.client_id === NOVA).message, 'Dear Meera,');
  assert.equal(reqs.find(r => r.client_id === ELD).due_date, '2027-01-08');
  assert.match(series.last_result, /2 requests created · no email address for Zenith Pharma/);
  assert.equal(new Date(series.next_run_at).toISOString(), ist('2027-02-01T10:00').toISOString());
  // they go out with the normal sending run
  await ob.sendDue(db, new Date(at.getTime() + 1000), later());
  assert.equal(w.sent.length, 2);
  assert.ok(reqs.every(r => r.status === 'waiting'));
  // paused series does not run
  series.active = false; series.next_run_at = ist('2027-02-01T10:00').toISOString();
  assert.equal(await ob.runDueSeries(db, ist('2027-02-01T10:05'), later()), 0);
});

test('request actions: stop, resume, complete, reopen', async () => {
  const w = world();
  const { requestId } = await ob.createRequest({ userId: RUTIK, from: ACC, to: ['ravi@eldersberg.com'], subject: 'Docs', message: 'Hi', items: ['X'], reminderMode: 'gentle' });
  const req = w.T.client_requests.find(r => r.id === requestId);
  await ob.requestAction(requestId, 'stop', {});
  assert.equal(req.next_reminder_at, null); assert.equal(req.reminder_mode, 'off');
  await ob.requestAction(requestId, 'resume', {});
  assert.equal(req.reminder_mode, 'gentle'); assert.ok(req.next_reminder_at);
  await ob.requestAction(requestId, 'complete', {});
  assert.equal(req.status, 'complete'); assert.equal(req.next_reminder_at, null);
  await ob.requestAction(requestId, 'reopen', {});
  assert.equal(req.status, 'waiting'); assert.ok(req.next_reminder_at);
  await assert.rejects(ob.requestAction(requestId, 'nonsense', {}), /Unknown/);
});

test('a request whose first email failed can be retried from the request', async () => {
  const w = world();
  const db = (await import('../tests/helpers/fake-server.mjs')).supabaseAdmin();
  const at = new Date(Date.now() + 3_600_000);
  const { requestId } = await ob.createRequest({ userId: RUTIK, from: ACC, to: ['ravi@eldersberg.com'], subject: 'Docs', message: 'Hi', items: ['X'], at });
  const req = w.T.client_requests.find(r => r.id === requestId);
  w.failGmail();
  await ob.sendDue(db, new Date(at.getTime() + 1000), later());
  assert.equal(req.status, 'failed');
  assert.match(req.last_error, /unavailable/);
  await ob.requestAction(requestId, 'retry', {});
  assert.equal(req.status, 'waiting');
  assert.equal(w.sent.length, 1);
  await assert.rejects(ob.requestAction(requestId, 'retry', {}), /no problem/);
});

test('requests must come from a switched-on ID (so the reply can be seen)', async () => {
  const w = world();
  w.T.mailboxes[1].sync_enabled = false;
  await assert.rejects(ob.createRequest({ userId: RUTIK, from: NIK, to: ['ravi@eldersberg.com'], subject: 'Docs', message: 'Hi', items: ['X'] }), /switched off/);
  await assert.rejects(ob.createSeries({ userId: RUTIK, from: NIK, clientId: ELD, subject: 'S', message: 'M', items: ['X'], day: 1, time: '10:00', dueDays: 7 }), /switched off/);
  assert.equal(w.T.client_requests.length, 0);
  assert.equal(w.sent.length, 0);
  // a plain email may still go out from it
  await ob.composeEmail({ userId: RUTIK, from: NIK, to: ['ravi@eldersberg.com'], subject: 'Hi', body: 'x' });
  assert.equal(w.sent.length, 1);
});

test('changing a scheduled request email keeps the request in step', async () => {
  const w = world();
  const at = new Date(Date.now() + 3_600_000);
  const { requestId } = await ob.createRequest({ userId: RUTIK, from: ACC, to: ['ravi@eldersberg.com'], subject: 'Docs', message: 'Hi', items: ['X'], at });
  const req = w.T.client_requests.find(r => r.id === requestId);
  const m = w.T.messages.find(x => x.request_id === requestId);
  const later2 = new Date(Date.now() + 7_200_000).toISOString();
  await ob.messageAction(m.id, 'reschedule', { at: later2 }, RUTIK);
  assert.equal(req.send_at, later2);
  await ob.messageAction(m.id, 'edit', { to: 'accounts@eldersberg.com', cc: 'ravi@eldersberg.com', body: 'Changed', subject: 'Docs please' }, RUTIK);
  assert.deepEqual(req.to_emails, ['accounts@eldersberg.com']);
  assert.deepEqual(req.cc_emails, ['ravi@eldersberg.com']);
  assert.equal(req.subject, 'Docs please');
  // and the reminders then go to the new address
  const db = (await import('../tests/helpers/fake-server.mjs')).supabaseAdmin();
  await ob.sendDue(db, new Date(Date.parse(later2) + 1000), later());
  assert.equal(req.status, 'waiting');
  await ob.requestAction(requestId, 'remind_now', {});
  assert.equal(w.sent[1].head.To, 'accounts@eldersberg.com');
});

test('documents sent in a separate email are flagged to the request owner (reminders keep going)', async () => {
  const w = world();
  const { requestId } = await ob.createRequest({ userId: RUTIK, from: ACC, to: ['ravi@eldersberg.com'], subject: 'GST docs', message: 'Hi', items: ['X'], followUp: MEERA });
  const msg = gm({ id: 'sep1', thread: 'gt-new', from: 'Ravi <ravi@eldersberg.com>', subject: 'Files', rfc: '<s1@e>', text: 'Here' });
  msg.payload = { mimeType: 'multipart/mixed', headers: msg.payload.headers, parts: [{ mimeType: 'text/plain', body: { data: b64('Here') } }, { mimeType: 'application/pdf', filename: 'bank.pdf', body: { attachmentId: 'att1', size: 10 } }] };
  await w.arrive(ACC, msg);
  const th = w.T.threads.find(t => t.gmail_thread_id === 'gt-new');
  assert.equal(th.client_id, ELD);
  assert.equal(th.assignee, MEERA);
  assert.ok(w.T.activity.some(a => /separate email/.test(a.text)));
  assert.equal(w.T.client_requests.find(r => r.id === requestId).status, 'waiting');
  // without attachments nothing is flagged
  await w.arrive(ACC, gm({ id: 'sep2', thread: 'gt-new2', from: 'Ravi <ravi@eldersberg.com>', subject: 'Question', rfc: '<s2@e>', text: 'When?' }));
  assert.equal(w.T.threads.find(t => t.gmail_thread_id === 'gt-new2').assignee, undefined);
});

test('send first now on a monthly request queues them for the next run', async () => {
  const w = world();
  const db = (await import('../tests/helpers/fake-server.mjs')).supabaseAdmin();
  const r = await ob.createSeries({ userId: RUTIK, from: ACC, groupId: GRP, subject: 'Docs {client}', message: 'Dear {contact},', items: ['X'], day: 1, time: '10:00', dueDays: 7, sendFirstNow: true });
  assert.equal(r.first.made, 2);
  assert.deepEqual(r.first.skipped, ['Zenith Pharma']);
  assert.equal(w.sent.length, 0);
  await ob.sendDue(db, new Date(Date.now() + 1000), later());
  assert.equal(w.sent.length, 2);
});
