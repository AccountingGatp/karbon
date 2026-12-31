// Reliability of the mail sync: one bad email, mail rescued from Spam, skipped emails,
// two mailboxes receiving the same email, the daily check, and the admin alert.
import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
register('./helpers/loader.mjs', import.meta.url);
process.env.ALLOWED_DOMAIN = 'gatpsolutions.com';
process.env.GMAIL_SYNC_UNITS_PER_MINUTE = '1000000000';
delete process.env.SYNC_ALERT_EMAIL;

const { runTick, quickSync, visibleIds } = await import('../lib/sync.ts');
const { forgetMailPrefs, lockMessage } = await import('../lib/sync-store.ts');
const { checkMailboxes } = await import('../lib/sync-alerts.ts');
const { errorStatus, RECONCILE_EVERY_MS } = await import('../lib/sync-engine.ts');

const ACC = '00000000-0000-4000-8000-0000000000a1';
const b64 = s => Buffer.from(s).toString('base64url');
const DAY = 86_400_000;
const ED = '00000000-0000-4000-8000-0000000000e2';
const ACC_MAIL = 'accounting@gatpsolutions.com', ED_MAIL = 'edbookkeeping@gatpsolutions.com';

// ---- a fake Gmail account ---------------------------------------------------------
function fakeGmail(email) {
  let hid = 1000;
  const msgs = new Map();         // id -> message
  const history = [];             // { historyId, id }
  let oldestHistory = 0;          // history before this is gone (404)
  const stats = { gets: 0, units: [], limited: 0, enforce: false };
  // Gmail's real per-mailbox limit: 6,000 units in any minute.
  const charge = (u) => {
    const now = Date.now();
    const used = stats.units.filter(([t]) => t > now - 60_000).reduce((a, [, x]) => a + x, 0);
    if (stats.enforce && used + u > 6000) { stats.limited++; throw Object.assign(new Error('User rate limit exceeded'), { response: { status: 403, data: { error: { errors: [{ reason: 'userRateLimitExceeded' }] } } } }); }
    stats.units.push([now, u]);
  };
  const add = (o) => {
    const id = o.id;
    const headers = Object.entries({ From: o.from, To: o.to || email, Subject: o.subject || 'Hello', 'Message-ID': `<${id}@x>`, ...(o.headers || {}) })
      .map(([name, value]) => ({ name, value }));
    msgs.set(id, { id, threadId: o.thread || 't-' + id, labelIds: o.labels || ['INBOX'], internalDate: String(o.at), snippet: 'x',
      payload: { mimeType: 'text/plain', body: { data: b64(o.text || 'Hi') }, headers } });
    hid++; history.push({ historyId: hid, id });
  };
  const api = {
    users: {
      getProfile: async () => { charge(1); return { data: { historyId: String(hid) } }; },
      history: {
        list: async ({ startHistoryId, pageToken, maxResults = 100 }) => {
          charge(2);
          if (Number(startHistoryId) < oldestHistory) throw Object.assign(new Error('Requested entity was not found.'), { response: { status: 404 } });
          const all = history.filter(h => h.historyId > Number(startHistoryId));
          const from = pageToken ? Number(pageToken) : 0;
          const page = all.slice(from, from + maxResults);
          const next = from + maxResults < all.length ? String(from + maxResults) : undefined;
          return { data: { history: page.map(h => ({ messagesAdded: [{ message: { id: h.id } }] })), nextPageToken: next, historyId: String(hid) } };
        }
      },
      messages: {
        list: async ({ q, pageToken, maxResults = 100 }) => {
          charge(5);
          const after = Number(/after:(\d+)/.exec(q)?.[1] || 0) * 1000, before = Number(/before:(\d+)/.exec(q)?.[1] || 1e13) * 1000;
          const all = [...msgs.values()].filter(m => +m.internalDate >= after && +m.internalDate < before).sort((a, b) => b.internalDate - a.internalDate);
          const from = pageToken ? Number(pageToken) : 0;
          const page = all.slice(from, from + maxResults);
          const next = from + maxResults < all.length ? String(from + maxResults) : undefined;
          return { data: { messages: page.map(m => ({ id: m.id })), nextPageToken: next } };
        },
        get: async ({ id }) => { charge(60); stats.gets++; const m = msgs.get(id); if (!m) throw Object.assign(new Error('nf'), { code: 404 }); return { data: m }; }
      }
    }
  };
  // Like Gmail: hidden mail is not in searches, and "Not spam" is a labelRemoved record.
  const list = api.users.messages.list;
  const isHidden = m => m.labelIds.some(l => ['SPAM', 'TRASH', 'DRAFT'].includes(l));
  api.users.messages.list = async a => {
    const hidden = [...msgs].filter(([, m]) => isHidden(m));
    hidden.forEach(([id]) => msgs.delete(id));
    try { return await list(a); } finally { hidden.forEach(([id, m]) => msgs.set(id, m)); }
  };
  const plainHistory = api.users.history.list;
  const removed = [];
  api.users.history.list = async a => {
    const r = await plainHistory(a);
    if ((a.historyTypes || []).includes('labelRemoved')) removed.filter(x => x.at > Number(a.startHistoryId))
      .forEach(x => r.data.history.push({ labelsRemoved: [{ message: { id: x.id, labelIds: ['INBOX'] }, labelIds: [x.label] }] }));
    return r;
  };
  const rescue = (id, label) => { msgs.get(id).labelIds = ['INBOX']; removed.push({ at: ++hid, id, label }); };
  return { api, add, rescue, msgs, stats, expireHistoryBefore: () => { oldestHistory = hid; }, get hid() { return hid; } };
}

function world() {
  globalThis.__tables = {
    mailboxes: [{ id: ACC, email: 'accounting@gatpsolutions.com', display_name: 'Accounting', sync_enabled: true, position: 0 }],
    clients: [{ id: 'eld', name: 'Eldersberg', email: null, email_domains: ['eldersberg.com'] }],
    contacts: [], threads: [], messages: [], activity: [], app_settings: [], client_requests: [], request_series: []
  };
  globalThis.__columns = null;
  forgetMailPrefs();
  const g = fakeGmail('accounting@gatpsolutions.com');
  globalThis.__gmail = (mb) => (mb === ACC ? g.api : null);
  const T = globalThis.__tables;
  const state = () => JSON.parse(T.app_settings.find(r => r.key === 'gmail_sync:mailbox:' + ACC)?.value || 'null');
  // The normal 65-second pause between runs, skipped so a test can run many in a row.
  const unpause = () => {
    const row = T.app_settings.find(r => r.key === 'gmail_sync:mailbox:' + ACC);
    if (row) { const s = JSON.parse(row.value); s.notBefore = 0; row.value = JSON.stringify(s); }
  };
  return { T, g, state, unpause, mb: () => T.mailboxes[0] };
}


function two() {
  const w = world();
  w.T.mailboxes.push({ id: ED, email: ED_MAIL, display_name: 'Ed', sync_enabled: true, position: 1 });
  const e = fakeGmail(ED_MAIL);
  globalThis.__gmail = mb => (mb === ACC ? w.g.api : mb === ED ? e.api : null);
  return { ...w, e };
}
const setState = (T, change) => T.app_settings.filter(r => r.key.startsWith('gmail_sync:mailbox:') )
  .forEach(r => { const s = JSON.parse(r.value); change(s); r.value = JSON.stringify(s); });
async function run(w, times = 1) { for (let i = 0; i < times; i++) { setState(w.T, s => { s.notBefore = 0; }); await runTick(); } }
const has = (w, id) => w.T.messages.some(m => m.gmail_message_id === id);
const client = 'C <c@eldersberg.com>';

test('one email Gmail cannot deliver never blocks the first import, and is imported once it works', async () => {
  const w = world(), now = Date.now();
  for (let i = 0; i < 400; i++) w.g.add({ id: 'o' + i, from: client, at: now - (i + 1) * 600_000 });
  const get = w.g.api.users.messages.get;
  let broken = true;
  w.g.api.users.messages.get = async a => { if (broken && a.id === 'o200') throw Object.assign(new Error('Backend Error'), { code: 500 }); return get(a); };
  await run(w, 8);
  assert.equal(w.state().mode, 'history', 'the import finishes');
  assert.equal(w.T.messages.length, 399);
  assert.ok(w.state().deferred.o200, 'the bad email is kept for retry');
  broken = false;
  setState(w.T, s => { s.deferred.o200.retryAt = 0; });
  await run(w, 1);
  assert.equal(has(w, 'o200'), true);
});

test('a Gmail outage loses nothing', async () => {
  const w = world(), now = Date.now();
  for (let i = 0; i < 150; i++) w.g.add({ id: 'o' + i, from: client, at: now - (i + 1) * 600_000 });
  const get = w.g.api.users.messages.get;
  w.g.api.users.messages.get = async () => { throw Object.assign(new Error('Backend Error'), { code: 503 }); };
  await run(w, 12);
  assert.equal(w.T.messages.length, 0);
  w.g.api.users.messages.get = get;
  for (let i = 0; i < 20; i++) { setState(w.T, s => { Object.values(s.deferred || {}).forEach(d => { d.retryAt = 0; }); }); await run(w); }
  assert.equal(w.T.messages.length, 150);
});

test('database error codes are not mistaken for a temporary server problem', () => {
  assert.equal(errorStatus({ code: '23502' }), 0);
  assert.equal(errorStatus({ code: 503 }), 503);
  assert.equal(errorStatus({ response: { status: 429 } }), 429);
});

for (const label of ['SPAM', 'TRASH']) test(`an old email moved out of ${label} is imported, however much newer mail there is`, async () => {
  const w = world(), now = Date.now();
  w.g.add({ id: 'rescued', from: client, at: now - 60 * DAY, labels: [label] });
  for (let i = 0; i < 150; i++) w.g.add({ id: 'n' + i, from: client, at: now - 8e6 + i * 1000 });
  await run(w, 4);
  assert.equal(has(w, 'rescued'), false);
  w.g.rescue('rescued', label);
  await run(w, 1);
  assert.equal(has(w, 'rescued'), true);
});

test('history: drafts and spam are not fetched; ordinary label changes are ignored', () => {
  assert.deepEqual(visibleIds([
    { messagesAdded: [{ message: { id: 'a', labelIds: ['INBOX'] } }, { message: { id: 'd', labelIds: ['DRAFT'] } }, { message: { id: 's', labelIds: ['SPAM'] } }, { message: { id: 'x' } }] },
    { labelsRemoved: [{ labelIds: ['UNREAD'], message: { id: 'read', labelIds: ['INBOX'] } }, { labelIds: ['SPAM'], message: { id: 'ok', labelIds: ['INBOX'] } }, { labelIds: ['SPAM'], message: { id: 'binned', labelIds: ['TRASH'] } }] },
    {}
  ]), ['a', 'x', 'ok']);
  assert.deepEqual(visibleIds(undefined), []);
});

test('an idle run downloads nothing, even with drafts and emails shared by two mailboxes', async () => {
  const w = two(), now = Date.now();
  for (let i = 0; i < 40; i++) {
    const headers = { 'Message-ID': `<shared${i}@x>` };
    w.g.add({ id: 'ga' + i, from: client, at: now - (i + 1) * 600_000, headers });
    w.e.add({ id: 'gb' + i, from: client, at: now - (i + 1) * 600_000, headers });
  }
  for (let i = 0; i < 3; i++) w.e.add({ id: 'd' + i, from: ED_MAIL, at: now - i, labels: ['DRAFT'] });
  await run(w, 5);
  assert.equal(w.T.messages.length, 40, 'each shared email is shown once');
  const before = w.g.stats.gets + w.e.stats.gets;
  await run(w, 3);
  assert.equal(w.g.stats.gets + w.e.stats.gets, before);
});

test('switching a mailbox off brings its shared emails in from the other one', async () => {
  const w = two(), headers = { 'Message-ID': '<both@x>' };
  w.g.add({ id: 'ga', from: client, at: Date.now() - 1000, headers });
  w.e.add({ id: 'gb', from: client, at: Date.now() - 1000, headers });
  await run(w, 3);
  assert.equal(w.T.messages.length, 1);
  const shown = has(w, 'ga') ? ACC : ED;
  w.T.mailboxes.find(m => m.id === shown).sync_enabled = false;
  await run(w, 1);
  assert.equal(w.T.messages.length, 2);
});

test('the same email arriving in two mailboxes at the same moment shows once', async () => {
  for (let k = 0; k < 10; k++) {
    const w = two();
    w.T.mailboxes.forEach(m => { m.history_id = '1000'; });
    const headers = { 'Message-ID': '<same@x>' };
    w.g.add({ id: 'ra', from: client, at: Date.now(), headers });
    w.e.add({ id: 'rb', from: client, at: Date.now(), headers });
    await Promise.all([quickSync({ emails: [ACC_MAIL] }), quickSync({ emails: [ED_MAIL] })]);
    assert.equal(w.T.messages.length, 1);
    assert.equal(w.T.threads.length, 1);
  }
});

test('message lock: a second holder waits, times out as a temporary error, and release is safe twice', async () => {
  world();
  const db = (await import('./helpers/fake-server.mjs')).supabaseAdmin();
  const unlock = await lockMessage(db, '<a@x>');
  await assert.rejects(lockMessage(db, '<a@x>', 150), { code: 'ETIMEDOUT' });
  await unlock(); await unlock();
  await (await lockMessage(db, '<a@x>', 150))();
});

test('the daily check finds and imports an email that was missed', async () => {
  const w = world(), now = Date.now();
  for (let i = 0; i < 150; i++) w.g.add({ id: 'n' + i, from: client, at: now - (i + 1) * 60_000 });
  await run(w, 5);
  assert.equal(w.state().gap, null, 'the first check is done');
  // lost: saved nowhere, and not among the newest 100
  w.T.messages.splice(w.T.messages.findIndex(m => m.gmail_message_id === 'n140'), 1);
  await run(w, 2);
  assert.equal(has(w, 'n140'), false, 'not due yet');
  setState(w.T, s => { s.reconciledAt -= RECONCILE_EVERY_MS; });
  await run(w, 1);
  assert.equal(has(w, 'n140'), true);
  assert.equal(new Set(w.T.messages.map(m => m.gmail_message_id)).size, 150);
});

test('raising INITIAL_SYNC_DAYS later brings in the older mail', async () => {
  const w = world(), now = Date.now();
  for (let i = 0; i < 120; i++) w.g.add({ id: 'recent' + i, from: client, at: now - (i + 1) * 60_000 });
  w.g.add({ id: 'older', from: client, at: now - 60 * DAY });
  try {
    await run(w, 4);
    assert.equal(has(w, 'older'), false);
    process.env.INITIAL_SYNC_DAYS = '90';
    await run(w, 2);
    assert.equal(has(w, 'older'), true);
  } finally { delete process.env.INITIAL_SYNC_DAYS; }
});

test('an email containing a NUL character is saved without it', async () => {
  const w = world();
  w.g.add({ id: 'nul', from: client, at: Date.now(), text: 'a\u0000b' });
  await run(w, 1);
  assert.equal(w.T.messages[0].body_text, 'ab');
});

test('admin alert: off by default; one email after about 30 minutes, once a day, sent from a working mailbox', async () => {
  const w = two(), sent = [], db = (await import('./helpers/fake-server.mjs')).supabaseAdmin();
  w.g.api.users.messages.send = async r => { sent.push(Buffer.from(r.requestBody.raw, 'base64url').toString()); return { data: { id: 's' + sent.length } }; };
  w.e.api.users.messages.send = async () => { throw new Error('the broken mailbox must not be used'); };
  const start = Date.now(), min = 60_000;
  const tick = async at => { w.T.mailboxes[0].last_checked_at = new Date(at).toISOString(); return checkMailboxes(db, at); };
  Object.assign(w.T.mailboxes[1], { last_checked_at: new Date(start).toISOString(), last_error: 'invalid_grant' });
  assert.equal(await tick(start + 60 * min), 'off');
  process.env.SYNC_ALERT_EMAIL = 'boss@gatpsolutions.com, not-an-address';
  try {
    for (let m = 1; m <= 29; m++) await tick(start + m * min);
    assert.equal(sent.length, 0);
    for (let m = 30; m <= 120; m++) await tick(start + m * min);
    assert.equal(sent.length, 1);
    assert.match(sent[0], /^To: boss@gatpsolutions\.com\r$/m);
    assert.match(sent[0], /^Subject: Kaarbon: edbookkeeping@gatpsolutions\.com has stopped syncing\r$/m);
    assert.match(Buffer.from(sent[0].split('\r\n\r\n')[1], 'base64').toString(), /invalid_grant/);
    await tick(start + 26 * 60 * min);
    assert.equal(sent.length, 2, 'reminded the next day');
    // fixed: the record is cleared, so a new problem starts a new count
    const later = start + 27 * 60 * min;
    w.T.mailboxes[1].last_checked_at = new Date(later).toISOString();
    await tick(later);
    assert.equal(w.T.app_settings.find(r => r.key === 'gmail_sync:alert:' + ED).value, '{}');
  } finally { delete process.env.SYNC_ALERT_EMAIL; }
});

test('the alert email itself does not appear in Triage', async () => {
  const w = world();
  w.g.add({ id: 'al', from: ACC_MAIL, to: 'boss@gatpsolutions.com', at: Date.now(), labels: ['SENT'], headers: { 'X-Kaarbon-Alert': '1' } });
  await run(w, 1);
  assert.equal(w.T.messages.length, 0);
});

test('OAuth invalid_grant is recognized from both structured Google responses and legacy messages', async () => {
  const { isInvalidGrant, RECONNECT_MESSAGE } = await import('../lib/sync-engine.ts');
  assert.equal(isInvalidGrant({response: {data: {error: 'invalid_grant'}}}), true);
  assert.equal(isInvalidGrant(new Error('invalid_grant')), true);
  assert.equal(isInvalidGrant(new Error('ECONNRESET')), false);
  assert.match(RECONNECT_MESSAGE, /Reconnect this mailbox/);
});

test('Gmail push watches are renewed daily, not only when about to expire', async () => {
  const { renewWatches } = await import('../lib/gmail-push.ts');
  const { supabaseAdmin } = await import('./helpers/fake-server.mjs');
  const w = world(), now = Date.now();
  const oldTopic = process.env.GMAIL_PUBSUB_TOPIC, oldToken = process.env.GMAIL_PUSH_TOKEN;
  process.env.GMAIL_PUBSUB_TOPIC = 'projects/test/topics/mail';
  process.env.GMAIL_PUSH_TOKEN = 'test-token';
  let calls = 0, clock = now;
  w.g.api.users.watch = async () => { calls++; return {data: {expiration: String(clock + 7 * DAY)}}; };
  try {
    const db = supabaseAdmin();
    await renewWatches(db, clock);
    assert.equal(calls, 1);
    clock += 2 * 60 * 60_000;
    await renewWatches(db, clock);
    assert.equal(calls, 1);
    clock = now + DAY + 1;
    await renewWatches(db, clock);
    assert.equal(calls, 2);
    assert.equal(w.mb().watch_expires_at, new Date(clock + 7 * DAY).toISOString());
  } finally {
    if (oldTopic === undefined) delete process.env.GMAIL_PUBSUB_TOPIC; else process.env.GMAIL_PUBSUB_TOPIC = oldTopic;
    if (oldToken === undefined) delete process.env.GMAIL_PUSH_TOKEN; else process.env.GMAIL_PUSH_TOKEN = oldToken;
  }
});

test('saved reconnect resumes a failed mailbox immediately, keeping previously imported emails and history', async () => {
  const w = world(), now = Date.now();
  w.T.mailbox_tokens = [{mailbox_id: ACC, updated_at: new Date(now - DAY).toISOString()}];
  w.g.add({id:'before-reconnect', from:client, at:now-DAY});
  await run(w);
  assert.ok(has(w,'before-reconnect'));
  const cursor = w.mb().history_id;
  const list = w.g.api.users.messages.list;
  w.g.api.users.messages.list = async () => {throw Object.assign(new Error('invalid_grant'), {response:{status:400,data:{error:'invalid_grant'}}});};
  w.unpause();
  await runTick();
  assert.match(w.mb().last_error, /invalid_grant/);
  assert.ok(w.state().notBefore > Date.now());
  w.g.api.users.messages.list = list;
  w.g.add({id:'after-reconnect', from:client, at:now});
  w.T.mailbox_tokens[0].updated_at = new Date().toISOString();
  // Crucially, do not manually unpause or reset the cursor.
  await runTick();
  assert.ok(has(w,'before-reconnect'));
  assert.ok(has(w,'after-reconnect'));
  assert.notEqual(w.mb().history_id, cursor);
  assert.equal(w.mb().last_error, null);
  assert.equal(w.T.messages.filter(m=>m.gmail_message_id==='before-reconnect').length, 1);
});


test('a reconnect during sync preserves the credential snapshot and retries with the actual new token', async () => {
  const w = world(), now = Date.now(), oldRevision = new Date(now - DAY).toISOString();
  w.T.mailbox_tokens = [{mailbox_id:ACC, refresh_token:'old-test-token', updated_at:oldRevision}];
  const snapshots = [];
  globalThis.__gmail = (mb, snapshot) => { snapshots.push({...snapshot}); return w.g.api; };
  w.g.add({id:'before', from:client, at:now-DAY});
  await run(w);
  const list = w.g.api.users.messages.list;
  const newRevision = new Date(now).toISOString();
  w.g.api.users.messages.list = async () => {
    Object.assign(w.T.mailbox_tokens[0], {refresh_token:'new-test-token', updated_at:newRevision});
    throw Object.assign(new Error('invalid_grant'), {response:{status:400,data:{error:'invalid_grant'}}});
  };
  w.unpause();
  const result = await runTick();
  assert.equal(result.mailboxes[ACC_MAIL].status, 'pending');
  assert.equal(w.mb().last_error, null);
  assert.equal(w.state().authTokenUpdatedAt, oldRevision);
  assert.equal(snapshots.at(-1).refresh_token, 'old-test-token');
  w.g.api.users.messages.list = list;
  w.g.add({id:'after',from:client,at:now});
  await runTick();
  assert.equal(snapshots.at(-1).refresh_token, 'new-test-token');
  assert.equal(w.state().authTokenUpdatedAt, newRevision);
  assert.ok(has(w,'before'));
  assert.ok(has(w,'after'));
  assert.equal(w.T.messages.filter(m=>m.gmail_message_id==='before').length,1);
});

test('scheduled idle polling skips only an up-to-date, watched mailbox; manual, push and fallback still import', async () => {
  const w = world(), now = Date.now(), revision = new Date(now - DAY).toISOString();
  const oldTopic = process.env.GMAIL_PUBSUB_TOPIC, oldToken = process.env.GMAIL_PUSH_TOKEN;
  process.env.GMAIL_PUBSUB_TOPIC = 'projects/test/topics/mail';
  process.env.GMAIL_PUSH_TOKEN = 'test-token';
  w.T.mailbox_tokens = [{ mailbox_id: ACC, refresh_token: 'test', updated_at: revision }];
  w.mb().watch_expires_at = new Date(now + 7 * DAY).toISOString();
  w.T.app_settings.push({ key: 'gmail_push:last_renew', value: String(now) });
  try {
    w.g.add({ id: 'existing', from: client, at: now - DAY });
    await run(w, 3);
    assert.equal(w.state().mode, 'history');
    assert.equal(w.state().gap, null);
    assert.ok(w.state().coveredDays);
    const before = w.g.stats.units.length;
    const saved = JSON.stringify(w.state());
    const checkedAt = w.mb().last_checked_at;
    await runTick({ idlePolling: true });
    assert.equal(w.g.stats.units.length, before, 'idle cron makes no Gmail requests');
    assert.equal(JSON.stringify(w.state()), saved, 'idle cron never changes the import checkpoint');
    assert.equal(w.mb().last_checked_at, checkedAt, 'idle cron does not pretend to check Gmail');

    w.g.add({ id: 'manual', from: client, at: Date.now() });
    w.unpause();
    await runTick();
    assert.ok(has(w, 'manual'), 'Sync now bypasses idle polling');

    w.g.add({ id: 'push', from: client, at: Date.now() });
    await quickSync({ emails: [ACC_MAIL], minGapMs: 0 });
    assert.ok(has(w, 'push'), 'Gmail push bypasses idle polling');

    w.g.add({ id: 'fallback', from: client, at: Date.now() });
    w.mb().last_checked_at = w.mb().last_synced_at = new Date(Date.now() - 301_000).toISOString();
    w.unpause();
    await runTick({ idlePolling: true });
    assert.ok(has(w, 'fallback'), 'fallback catches mail even if push never arrives');
    assert.equal(w.T.messages.filter(m => m.gmail_message_id === 'existing').length, 1);
  } finally {
    if (oldTopic === undefined) delete process.env.GMAIL_PUBSUB_TOPIC; else process.env.GMAIL_PUBSUB_TOPIC = oldTopic;
    if (oldToken === undefined) delete process.env.GMAIL_PUSH_TOKEN; else process.env.GMAIL_PUSH_TOKEN = oldToken;
  }
});

test('idle polling guard is fail-safe for backlog, watch, credential, retry and reconciliation', async () => {
  const { canDeferIdlePoll, freshState, RECONCILE_EVERY_MS } = await import('../lib/sync-engine.ts');
  const now = Date.now(), rev = new Date(now - DAY).toISOString();
  const mailbox = { history_id: '123', last_synced_at: new Date(now - 1000).toISOString(),
    last_checked_at: new Date(now - 1000).toISOString(), watch_expires_at: new Date(now + DAY).toISOString() };
  const state = { ...freshState(mailbox), authTokenUpdatedAt: rev, coveredDays: 30, reconciledAt: now - 1000 };
  const can = (s = state, m = mailbox, r = rev, enabled = true, days = 30) => canDeferIdlePoll(s, m, r, enabled, now, days);
  assert.equal(can(), true);
  for (const patch of [{mode:'initial'}, {pending:['x']}, {pageToken:'next'}, {gap:{}}, {older:{}},
    {live:{}}, {failures:1}, {quota:true}, {deferred:{x:{retryAt:now, failures:1}}},
    {reconciledAt:now-RECONCILE_EVERY_MS}, {coveredDays:1}, {baseHistoryId:'122'}]) {
    assert.equal(can({...state, ...patch}), false);
  }
  assert.equal(can(state, mailbox, 'new-token'), false);
  assert.equal(can(state, mailbox, rev, false), false);
  assert.equal(can(state, {...mailbox, watch_expires_at: null}), false);
  assert.equal(can(state, {...mailbox, watch_expires_at: new Date(now + 1000).toISOString()}), false);
  assert.equal(can(state, {...mailbox, last_error: 'invalid_grant'}), false);
  assert.equal(can(state, {...mailbox, last_checked_at: new Date(now - 300_000).toISOString()}), false);
  assert.equal(can(state, mailbox, rev, true, 60), false);
});
