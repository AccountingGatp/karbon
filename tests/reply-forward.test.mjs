// End-to-end server flow with an in-memory database and fake Gmail accounts:
// a teammate's forward, replying from another email ID, the client's answer
// coming back to the same conversation, and no duplicate copies.
import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
register('./helpers/loader.mjs', import.meta.url);
process.env.ALLOWED_DOMAIN = 'gatpsolutions.com';

const { importMessage, refIds } = await import('../lib/sync.ts');
const { deliver, schedule, withShared } = await import('../lib/send.ts');

const ACC = 'mb-acc', NIK = 'mb-nik';
const b64 = s => Buffer.from(s).toString('base64url');
const gm = (o) => ({
  id: o.id, threadId: o.thread, labelIds: o.labels || ['INBOX'], internalDate: String(o.at || Date.now()), snippet: o.text.slice(0, 60),
  payload: { mimeType: 'text/plain', body: { data: b64(o.text) }, headers: Object.entries({ From: o.from, To: o.to || '', Subject: o.subject, 'Message-ID': o.rfc, ...(o.headers || {}) }).map(([name, value]) => ({ name, value })) }
});
const ALL_COLUMNS = null;

function world({ columns = ALL_COLUMNS } = {}) {
  globalThis.__tables = {
    mailboxes: [{ id: ACC, email: 'accounting@gatpsolutions.com', display_name: 'Accounting' }, { id: NIK, email: 'nikhar@gatpsolutions.com', display_name: 'Nikhar Jain' }],
    clients: [{ id: 'eld', name: 'Eldersberg Pvt Ltd', email: null, email_domains: ['eldersberg.com'] }],
    contacts: [], threads: [], messages: [], activity: []
  };
  globalThis.__columns = columns;
  const inbox = { [ACC]: new Map(), [NIK]: new Map() };
  const sent = [];
  let k = 0;
  globalThis.__gmail = (mb) => inbox[mb] && {
    users: { messages: {
      get: async ({ id, format }) => {
        const m = inbox[mb].get(id);
        if (!m) throw Object.assign(new Error('nf'), { code: 404 });
        return { data: format === 'metadata' ? { payload: { headers: m.payload.headers.filter(h => h.name === 'Message-ID') } } : m };
      },
      send: async ({ requestBody }) => {
        const raw = Buffer.from(requestBody.raw, 'base64url').toString();
        const id = 'sent' + (++k);
        const rfc = `<${id}@mail.gmail.com>`;
        inbox[mb].set(id, { payload: { headers: [{ name: 'Message-ID', value: rfc }] } });
        sent.push({ mb, threadId: requestBody.threadId, raw, id, rfc });
        return { data: { id } };
      }
    } }
  };
  const deliverTo = (mb, msg) => { inbox[mb].set(msg.id, msg); return importMessage(globalThis.__gmail(mb), globalThis.__tables.mailboxes.find(m => m.id === mb), msg.id); };
  return { T: globalThis.__tables, sent, deliverTo };
}

const forward = gm({
  id: 'g1', thread: 'acc-t1', from: 'Nikhar Jain <nikhar@gatpsolutions.com>', to: 'accounting@gatpsolutions.com', subject: 'Fwd: GST invoices', rfc: '<fwd1@gatp>',
  text: 'Please file these.\n\n---------- Forwarded message ---------\nFrom: Ravi Sharma <ravi@eldersberg.com>\nTo: Nikhar <nikhar@gatpsolutions.com>\n\nInvoices attached.'
});

test('a teammate forward is sorted to the client inside it', async () => {
  const w = world();
  assert.equal(await w.deliverTo(ACC, forward), true);
  const th = w.T.threads[0], m = w.T.messages[0];
  assert.equal(th.client_id, 'eld');
  assert.equal(m.fwd_from_email, 'ravi@eldersberg.com');
  assert.equal(m.fwd_from_name, 'Ravi Sharma');
  assert.deepEqual(th.participants, ['Ravi Sharma via Nikhar']);
  assert.equal(th.folder, 'inbox');
});

test('before the database update the forward still imports and is still sorted', async () => {
  const w = world({ columns: { messages: ['thread_id', 'gmail_message_id', 'from_name', 'from_email', 'to_emails', 'cc_emails', 'sent_at', 'body_text', 'body_html', 'snippet', 'rfc_message_id', 'is_outbound', 'attachments', 'id', 'status', 'mode', 'created_by'] } });
  assert.equal(await w.deliverTo(ACC, forward), true);
  assert.equal(w.T.threads[0].client_id, 'eld');
  assert.equal(w.T.messages[0].fwd_from_email, undefined);
});

test('replying as nikhar@ on an accounting@ email, then the client answers nikhar', async () => {
  const w = world();
  await w.deliverTo(ACC, forward);
  const th = w.T.threads[0];
  await deliver(th.id, { to: ['ravi@eldersberg.com'], text: 'Received, thanks.', mode: 'reply', userId: 'u-rutik', fromMailboxId: NIK, ccShared: true });
  const s = w.sent[0];
  assert.equal(s.mb, NIK, 'sent through nikhar’s Gmail');
  assert.equal(s.threadId, undefined, 'another account cannot use accounting’s Gmail thread id');
  assert.match(s.raw, /^From: Nikhar Jain <nikhar@gatpsolutions\.com>/m);
  assert.match(s.raw, /^Cc: accounting@gatpsolutions\.com/m);
  assert.match(s.raw, /^In-Reply-To: <fwd1@gatp>/m);
  const out = w.T.messages.find(m => m.is_outbound);
  assert.equal(out.thread_id, th.id);
  assert.equal(out.from_email, 'nikhar@gatpsolutions.com');
  assert.equal(out.send_mailbox_id, NIK);
  assert.equal(out.rfc_message_id, s.rfc);
  assert.equal(out.created_by, 'u-rutik');
  th.folder = 'cleared'; th.unread = false;

  // accounting@ also receives the cc'd copy of that reply: not shown twice
  assert.equal(await w.deliverTo(ACC, gm({ id: 'g2', thread: 'acc-t1', from: 'Nikhar Jain <nikhar@gatpsolutions.com>', subject: 'Re: GST invoices', rfc: s.rfc, text: 'Received, thanks.' })), false);
  assert.equal(w.T.messages.filter(m => m.thread_id === th.id).length, 2);

  // nikhar@'s copy of its own sent mail is already known by its Gmail id
  w.T.messages.length; // unchanged
  // the client answers only nikhar@ (a new Gmail thread in nikhar's mailbox)
  const ans = gm({ id: 'n1', thread: 'nik-t9', from: 'Ravi Sharma <ravi@eldersberg.com>', to: 'nikhar@gatpsolutions.com', subject: 'Re: GST invoices', rfc: '<ans1@eld>',
    text: 'Great, also see the March bill.', headers: { 'In-Reply-To': s.rfc, References: `<fwd1@gatp> ${s.rfc}` } });
  assert.equal(await w.deliverTo(NIK, ans), true);
  assert.equal(w.T.threads.length, 1, 'no separate conversation in nikhar’s mailbox');
  const back = w.T.messages.find(m => m.gmail_message_id === 'n1');
  assert.equal(back.thread_id, th.id);
  assert.equal(th.folder, 'inbox', 'the conversation comes back to Triage');
  assert.equal(th.unread, true);

  // the next reply defaults to threading under the latest message
  await deliver(th.id, { to: ['ravi@eldersberg.com'], text: 'Will do.', mode: 'reply', fromMailboxId: NIK, ccShared: false });
  assert.match(w.sent[1].raw, /^In-Reply-To: <ans1@eld>/m);
  assert.match(w.sent[1].raw, new RegExp('^References: <fwd1@gatp> ' + s.rfc.replace(/[<>.@]/g, '\\$&') + ' <ans1@eld>', 'm'));
  assert.doesNotMatch(w.sent[1].raw, /^Cc:/m);
});

test('replying from the conversation’s own mailbox stays in its Gmail thread', async () => {
  const w = world();
  await w.deliverTo(ACC, forward);
  await deliver(w.T.threads[0].id, { to: ['ravi@eldersberg.com'], text: 'Hi', mode: 'reply', fromMailboxId: null, ccShared: true });
  assert.equal(w.sent[0].mb, ACC);
  assert.equal(w.sent[0].threadId, 'acc-t1');
  assert.doesNotMatch(w.sent[0].raw, /^Cc:/m);
});

test('a scheduled reply remembers which ID sends it', async () => {
  const w = world();
  await w.deliverTo(ACC, forward);
  const id = w.T.threads[0].id;
  await schedule(id, { to: ['ravi@eldersberg.com'], text: 'Tomorrow', mode: 'reply', at: new Date().toISOString(), fromMailboxId: NIK, ccShared: true });
  const row = w.T.messages.find(m => m.status === 'scheduled');
  assert.equal(row.send_mailbox_id, NIK);
  assert.deepEqual(row.cc_emails, ['accounting@gatpsolutions.com']);
  await deliver(id, { to: row.to_emails, cc: row.cc_emails, text: row.body_text, mode: 'reply', existingId: row.id });
  assert.equal(w.sent[0].mb, NIK);
  assert.equal(row.status, 'sent');
});

test('an ID that is not connected gives a clear error', async () => {
  const w = world();
  await w.deliverTo(ACC, forward);
  await assert.rejects(deliver(w.T.threads[0].id, { to: ['ravi@eldersberg.com'], text: 'x', mode: 'reply', fromMailboxId: 'gone' }), /no longer connected/);
});

test('helpers', () => {
  assert.deepEqual(refIds('<a@x>', '<b@y> <a@x>'), ['<a@x>', '<b@y>']);
  assert.deepEqual(withShared([], ['c@x.com'], 'accounting@gatpsolutions.com', 'nikhar@gatpsolutions.com'), ['accounting@gatpsolutions.com']);
  assert.deepEqual(withShared(['Accounting@gatpsolutions.com'], [], 'accounting@gatpsolutions.com', 'n@g.com'), ['Accounting@gatpsolutions.com']);
  assert.deepEqual(withShared([], [], 'accounting@gatpsolutions.com', 'accounting@gatpsolutions.com'), []);
});

test('the same client email to accounting@ and nikhar@ shows once; a private follow-up to nikhar stays separate', async () => {
  const w = world();
  const both = { from: 'Ravi Sharma <ravi@eldersberg.com>', to: 'accounting@gatpsolutions.com, nikhar@gatpsolutions.com', subject: 'Ledger query', rfc: '<both1@eld>', text: 'Please check the ledger.' };
  assert.equal(await w.deliverTo(ACC, gm({ id: 'a1', thread: 'acc-x', ...both })), true);
  assert.equal(await w.deliverTo(NIK, gm({ id: 'b1', thread: 'nik-x', ...both })), false);
  assert.equal(w.T.threads.length, 1);
  // hidden (switched-off) mailbox copies do not count as shown
  w.T.mailboxes[0].sync_enabled = false;
  assert.equal(await w.deliverTo(NIK, gm({ id: 'b2', thread: 'nik-y', ...both, rfc: '<both1@eld>' })), true);
  w.T.mailboxes[0].sync_enabled = true;
  // a separate email only to nikhar is its own conversation
  assert.equal(await w.deliverTo(NIK, gm({ id: 'b3', thread: 'nik-z', from: 'Ravi Sharma <ravi@eldersberg.com>', to: 'nikhar@gatpsolutions.com', subject: 'Personal note', rfc: '<p1@eld>', text: 'Just for you.' })), true);
  assert.equal(w.T.threads.length, 3);
  assert.equal(w.T.threads.every(t => t.client_id === 'eld'), true);
});

test('the firm’s own domain on a client never sorts the team’s mail to it', async () => {
  const w = world();
  w.T.clients[0].email_domains.push('gatpsolutions.com');
  await w.deliverTo(ACC, gm({ id: 'i1', thread: 'acc-i', from: 'Sir <sir@gatpsolutions.com>', subject: 'Lunch?', rfc: '<l1@g>', text: 'Lunch at 1?' }));
  assert.equal(w.T.threads[0].client_id, null);
});

test('before the 20261218100000 database update, replies and scheduled emails still send', async () => {
  const w = world({ columns: { messages: ['thread_id', 'gmail_message_id', 'from_name', 'from_email', 'to_emails', 'cc_emails', 'sent_at', 'body_text', 'body_html', 'snippet', 'rfc_message_id', 'is_outbound', 'attachments', 'id', 'status', 'mode', 'created_by', 'send_mailbox_id', 'fwd_from_email', 'fwd_from_name'] } });
  globalThis.__oldStatuses = true;
  try {
    await w.deliverTo(ACC, forward);
    const th = w.T.threads[0];
    await deliver(th.id, { to: ['ravi@eldersberg.com'], text: 'Hi', mode: 'reply', userId: 'u1' });
    assert.equal(w.sent.length, 1);
    const out = w.T.messages.find(m => m.is_outbound);
    assert.equal(out.status, 'sent'); assert.equal(out.created_by, 'u1');
    await schedule(th.id, { to: ['ravi@eldersberg.com'], text: 'Later', mode: 'reply', at: new Date().toISOString() });
    const row = w.T.messages.find(m => m.status === 'scheduled');
    await deliver(th.id, { to: row.to_emails, text: row.body_text, mode: 'reply', existingId: row.id });
    assert.equal(row.status, 'sent');
    assert.equal(w.sent.length, 2);
    // and a second run does not send it again
    assert.equal(await deliver(th.id, { to: row.to_emails, text: row.body_text, mode: 'reply', existingId: row.id }), null);
    assert.equal(w.sent.length, 2);
  } finally { globalThis.__oldStatuses = false; }
});
