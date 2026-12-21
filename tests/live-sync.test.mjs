// The real sync code (runTick, quickSync, importMessage) against an in-memory database
// and a fake Gmail that behaves like a busy shared mailbox.
import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
register('./helpers/loader.mjs', import.meta.url);
process.env.ALLOWED_DOMAIN = 'gatpsolutions.com';
delete process.env.AUTO_LOW_PRIORITY;
process.env.GMAIL_SYNC_UNITS_PER_MINUTE = '1000000000'; // most tests: no pacing (one test below uses the real limit)

const { runTick, quickSync } = await import('../lib/sync.ts');
const { forgetMailPrefs } = await import('../lib/sync-store.ts');
const { pushedEmail, tokenMatches } = await import('../lib/gmail-push.ts');

const ACC = '00000000-0000-4000-8000-0000000000a1';
const b64 = s => Buffer.from(s).toString('base64url');
const DAY = 86_400_000;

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
  return { api, add, msgs, stats, expireHistoryBefore: () => { oldestHistory = hid; }, get hid() { return hid; } };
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

test('a busy shared mailbox: first import finishes, a flood of new mail is all imported once, status is live', async () => {
  const w = world();
  const now = Date.now();
  for (let i = 0; i < 900; i++) w.g.add({ id: 'old' + i, from: 'Client <c' + (i % 20) + '@eldersberg.com>', at: now - (i + 1) * 2_000_000, thread: 'th-old' + Math.floor(i / 2) });
  await runTick();                         // captures the cursor and starts importing
  assert.equal(w.state().mode, 'initial');
  assert.match(w.mb().sync_note, /Importing recent mail · [\d,]+ imported so far/);
  assert.ok(w.mb().last_checked_at, 'Settings shows when Gmail was last reached');
  for (let i = 0; i < 260; i++) w.g.add({ id: 'new' + i, from: 'Client <n' + i + '@eldersberg.com>', at: Date.now() + i, thread: 'th-new' + i });
  let runs = 0;
  while (w.state().mode !== 'history' && runs < 20) { w.unpause(); await runTick(); runs++; }
  assert.equal(w.state().mode, 'history', 'the first import finishes');
  const ids = w.T.messages.map(m => m.gmail_message_id);
  assert.equal(new Set(ids).size, ids.length, 'no email saved twice');
  assert.equal(ids.length, 1160, 'every old and every new email');
  assert.equal(w.mb().sync_note, null);
  assert.ok(w.mb().last_synced_at);
  assert.equal(w.mb().history_id, String(w.g.hid));
  assert.equal(new Set(w.T.threads.map(t => t.gmail_thread_id)).size, w.T.threads.length, 'one conversation per Gmail thread, even with parallel imports');
  assert.equal(w.T.threads.find(t => t.gmail_thread_id === 'th-old0').message_count, 2);
  // then: plain history, new mail in one quick check
  w.g.add({ id: 'later1', from: 'Ravi <ravi@eldersberg.com>', at: Date.now() + 1e6 });
  const gets = w.g.stats.gets;
  w.mb().last_checked_at = null;
  const r = await quickSync({ seconds: 25 });
  assert.equal(r['accounting@gatpsolutions.com'].status, 'complete');
  assert.ok(w.T.messages.some(m => m.gmail_message_id === 'later1'));
  assert.equal(w.g.stats.gets, gets + 1, 'only the one new email is fetched');
});

test('busy mailbox mid-import: the newest email shows at the first quick check (Triage open)', async () => {
  const w = world();
  const now = Date.now();
  for (let i = 0; i < 2000; i++) w.g.add({ id: 'old' + i, from: 'C <c@eldersberg.com>', at: now - (i + 1) * 600_000 });
  await runTick();                                   // first import starts, far from finished
  assert.equal(w.state().mode, 'initial');
  for (let i = 0; i < 700; i++) w.g.add({ id: 'flood' + i, from: 'C <f@eldersberg.com>', at: Date.now() + i });
  w.g.add({ id: 'LATEST', from: 'Ravi <ravi@eldersberg.com>', subject: 'Urgent: TDS payment', at: Date.now() + 10_000 });
  w.mb().last_checked_at = null;
  await quickSync({ seconds: 22 });
  const latest = w.T.messages.find(m => m.gmail_message_id === 'LATEST');
  assert.ok(latest, 'the newest email is in Triage straight away');
  assert.equal(w.T.threads.find(t => t.id === latest.thread_id).folder, 'inbox');
  assert.equal(new Set(w.T.messages.map(m => m.gmail_message_id)).size, w.T.messages.length, 'nothing twice');
});

test('accounting@ as it is saved today (old format, stuck) resumes and finishes', async () => {
  const w = world();
  const start = Date.now() - 4 * DAY;
  for (let i = 0; i < 50; i++) w.g.add({ id: 'o' + i, from: 'C <c@eldersberg.com>', at: start - (i + 1) * 3_600_000 });
  const cursor = String(w.g.hid);
  for (let i = 0; i < 150; i++) w.g.add({ id: 'n' + i, from: 'C <n@eldersberg.com>', at: start + (i + 1) * 60_000 });
  // 100 newest already imported by the old live pass, the backlog never started
  w.T.app_settings.push({ key: 'gmail_sync:mailbox:' + ACC, value: JSON.stringify({ version: 1, mode: 'initial', baseHistoryId: null, targetHistoryId: cursor,
    query: `after:${Math.floor((start - 30 * DAY) / 1000)} before:${Math.floor(start / 1000) + 1} -in:chats -in:spam -in:trash`, pageToken: null, pending: [], lastPage: false,
    notBefore: 0, failures: 0, liveAfter: start - 5 * 60_000 }) });
  for (let i = 50; i < 150; i++) {   // the old engine had imported these
    const th = { id: 'th' + i, mailbox_id: ACC, gmail_thread_id: 't-n' + i, subject: 'x', folder: 'inbox' };
    w.T.threads.push(th);
    w.T.messages.push({ id: 'm' + i, thread_id: th.id, gmail_message_id: 'n' + i, status: 'sent', sent_at: new Date().toISOString() });
  }
  let runs = 0;
  while (w.state().mode !== 'history' && runs < 10) { w.unpause(); await runTick(); runs++; }
  assert.equal(w.state().mode, 'history');
  const ids = new Set(w.T.messages.map(m => m.gmail_message_id));
  assert.equal(['o0', 'o49', 'n0', 'n49', 'n149'].every(id => ids.has(id)), true, 'the gap and the backlog are filled');
  assert.equal(w.T.messages.length, 200);
});

test('Gmail history expired while stuck: a catch-up search fills it, nothing missed', async () => {
  const w = world();
  for (let i = 0; i < 30; i++) w.g.add({ id: 'a' + i, from: 'C <c@eldersberg.com>', at: Date.now() - (i + 1) * 3_600_000 });
  await runTick();
  for (let i = 0; i < 40; i++) w.g.add({ id: 'b' + i, from: 'C <c@eldersberg.com>', at: Date.now() - 40_000 + i * 1000 });
  w.g.expireHistoryBefore();
  let runs = 0;
  do { w.unpause(); await runTick(); runs++; } while ((w.state().mode !== 'history' || w.state().gap) && runs < 10);
  assert.equal(w.T.messages.length, 70);
});

test('Karbon-like Triage: automatic mail stays with an FYI tag; mail sent from Gmail shows, read', async () => {
  const w = world();
  w.T.mailboxes[0].history_id = String(w.g.hid);
  w.g.add({ id: 'paypal', from: 'PayPal <service@paypal.com>', at: Date.now(), headers: { 'List-Unsubscribe': '<mailto:u@paypal.com>' } });
  w.g.add({ id: 'payroll', from: 'Accounting <accounting@gatpsolutions.com>', to: 'ashish@client.com', at: Date.now() + 1, labels: ['SENT'] });
  await runTick();
  const t = id => w.T.threads.find(x => x.gmail_thread_id === 't-' + id);
  assert.equal(t('paypal').folder, 'inbox');
  assert.deepEqual(t('paypal').labels, ['FYI']);
  assert.equal(t('payroll').folder, 'inbox');
  assert.equal(t('payroll').unread, false);
  // the firm switches both back
  w.T.app_settings.push({ key: 'mail:automated', value: 'low' }, { key: 'mail:sent_from_gmail', value: 'sent' });
  forgetMailPrefs();
  w.g.add({ id: 'alert2', from: 'Google <no-reply@accounts.google.com>', at: Date.now() + 2 });
  w.g.add({ id: 'sent2', from: 'Accounting <accounting@gatpsolutions.com>', to: 'x@client.com', at: Date.now() + 3, labels: ['SENT'] });
  w.unpause(); const out2 = await runTick();
  assert.equal(t('alert2').folder, 'low');
  assert.equal(t('sent2').folder, 'cleared');
});

test('quick checks: at most every 30 seconds per mailbox, and never alongside another run', async () => {
  const w = world();
  w.T.mailboxes[0].history_id = String(w.g.hid);
  w.T.mailboxes[0].last_checked_at = new Date().toISOString();
  assert.equal((await quickSync())['accounting@gatpsolutions.com'], 'fresh');
  w.T.mailboxes[0].last_checked_at = null;
  w.T.app_settings.push({ key: 'gmail_sync:lock:' + ACC, value: JSON.stringify({ token: 'other', expiresAt: Date.now() + 60_000 }) });
  assert.equal((await quickSync())['accounting@gatpsolutions.com'], 'busy');
  w.T.app_settings.find(r => r.key === 'gmail_sync:lock:' + ACC).value = '{}';
  w.g.add({ id: 'x1', from: 'C <c@eldersberg.com>', at: Date.now() });
  assert.equal((await quickSync())['accounting@gatpsolutions.com'].status, 'complete');
  assert.equal(w.T.messages.length, 1);
  // a 5-minute run while a quick check holds the mailbox just skips it
  w.T.app_settings.find(r => r.key === 'gmail_sync:lock:' + ACC).value = JSON.stringify({ token: 'q', expiresAt: Date.now() + 60_000 });
  const out = await runTick();
  assert.equal(out.mailboxes['accounting@gatpsolutions.com'].status, 'busy');
});

test('switched-off mailboxes are not synced', async () => {
  const w = world();
  w.T.mailboxes[0].sync_enabled = false;
  w.g.add({ id: 'z', from: 'C <c@eldersberg.com>', at: Date.now() });
  await runTick(); await quickSync();
  assert.equal(w.T.messages.length, 0);
});

test('Gmail push: token check and message parsing', () => {
  process.env.GMAIL_PUSH_TOKEN = 's3cret-token-value';
  assert.equal(tokenMatches('s3cret-token-value'), true);
  assert.equal(tokenMatches('wrong'), false);
  assert.equal(tokenMatches(null), false);
  const data = Buffer.from(JSON.stringify({ emailAddress: 'Accounting@GatpSolutions.com', historyId: '99' })).toString('base64');
  assert.equal(pushedEmail({ message: { data } }), 'accounting@gatpsolutions.com');
  assert.equal(pushedEmail({ message: { data: 'not base64 json' } }), null);
  assert.equal(pushedEmail(null), null);
  delete process.env.GMAIL_PUSH_TOKEN;
  assert.equal(tokenMatches('anything'), false, 'push is off without a token');
});

test("Gmail's real limit: a busy accounting@ never hits it, new mail stays live, the import finishes", async () => {
  const realNow = Date.now;
  let clock = realNow();
  Date.now = () => clock;
  process.env.GMAIL_SYNC_UNITS_PER_MINUTE = '';          // the real default
  try {
    const w = world();
    w.g.stats.enforce = true;
    for (let i = 0; i < 600; i++) w.g.add({ id: 'old' + i, from: 'C <c' + (i % 9) + '@eldersberg.com>', at: clock - (i + 1) * 3_000_000 });
    let latestSeenAfter = [];
    // One hour: the 5-minute job, Triage open (a quick check every minute), new mail now and then.
    for (let minute = 0; minute < 60; minute++) {
      if (minute % 7 === 3) w.g.add({ id: 'new' + minute, from: 'Ravi <ravi@eldersberg.com>', at: clock });
      w.mb().last_checked_at = null;
      await quickSync({ seconds: 22 });
      if (minute % 5 === 0) { w.unpause(); await runTick(); }
      if (minute % 7 === 3) latestSeenAfter.push(w.T.messages.some(m => m.gmail_message_id === 'new' + minute));
      clock += 60_000;
    }
    assert.equal(w.g.stats.limited, 0, 'Gmail never had to refuse a request');
    assert.deepEqual(latestSeenAfter, latestSeenAfter.map(() => true), 'every new email showed in the same minute');
    assert.equal(w.state().mode, 'history', 'the first import finished within the hour');
    assert.equal(new Set(w.T.messages.map(m => m.gmail_message_id)).size, w.g.msgs.size, 'everything imported, once');
    assert.equal(w.mb().last_error ?? null, null);
  } finally {
    Date.now = realNow;
    process.env.GMAIL_SYNC_UNITS_PER_MINUTE = '1000000000';
  }
});

