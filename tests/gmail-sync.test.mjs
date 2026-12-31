import test from 'node:test';
import assert from 'node:assert/strict';
import {
  runMailboxBatch, MAX_MESSAGES_PER_BATCH, MIN_RETRY_MS, retryDelay,
  isQuotaError, initialQuery, getInitialDays, progressNote,
  SYNC_UNITS_PER_MINUTE, NEWEST_RESERVE, GMAIL_COST
} from '../lib/sync-engine.ts';
import { acquireSyncLease, releaseSyncLease } from '../lib/sync-store.ts';

const quotaError = Object.assign(new Error("Quota exceeded for quota metric 'Total Query Cost'"), { code: 403 });
const clone = v => structuredClone(v);
function fixture({ mailbox = {}, pages = [], existing = [], behavior = {} } = {}) {
  let now = 1800000000000, persisted = null, checkpoint = mailbox.history_id || null;
  const seen = new Set(existing), calls = [], completed = [], saved = [];
  const d = {
    now: () => now,
    wait: async ms => { calls.push(['wait', ms]); now += ms; },
    load: async () => clone(persisted),
    save: async s => { persisted = clone(s); saved.push(clone(s)); },
    profile: async () => { calls.push(['profile']); return '1000'; },
    list: async s => { calls.push(['list', s.mode, s.baseHistoryId, s.pageToken, s.query]); return behavior.list ? behavior.list(s) : pages[s.pageToken ? Number(s.pageToken) : 0]; },
    importOne: async id => {
      calls.push(['import', id]);
      if (behavior.importOne) await behavior.importOne(id, { seen, advance: n => { now += n; } });
      if (seen.has(id)) return false;
      seen.add(id);
      return true;
    },
    complete: async id => { checkpoint = id; completed.push(id); }
  };
  return {
    d, seen, calls, completed, saved, advance: n => { now += n; },
    get state() { return persisted; }, get checkpoint() { return checkpoint; },
    batch: (cap = MAX_MESSAGES_PER_BATCH, ms = 45000, extra = {}) => runMailboxBatch(mailbox, d, now + ms, 30, { maxMessages: cap, concurrency: 1, unitsPerMinute: 1e9, ...extra })
  };
}

test('initial sync paginates, preserves pending work and advances only once all pages are complete', async () => {
  const f = fixture({ pages: [
    { ids: ['a', 'b', 'c'], nextPageToken: '1' },
    { ids: ['d','e'], nextPageToken: null }
  ]});
  assert.equal((await f.batch(2)).status, 'pending');
  assert.deepEqual(f.state.pending, ['c']); assert.deepEqual(f.completed, []);
  assert.equal((await f.batch(2)).imported, 0); // manual click during cooldown
  f.advance(MIN_RETRY_MS + 1);
  assert.equal((await f.batch(2)).status, 'pending');
  assert.deepEqual(f.state.pending, ['e']); assert.equal(f.checkpoint, null);
  f.advance(MIN_RETRY_MS + 1);
  assert.equal((await f.batch(2)).status, 'complete');
  assert.deepEqual([...f.seen], ['a','b','c','d','e']);
  assert.deepEqual(f.completed, ['1000']);
  assert.equal(f.calls.filter(x => x[0] === 'profile').length, 1);
  assert.equal((await f.batch(2)).status, 'pending'); // completed run still paced
});

test('quota error preserves failed ID plus all later IDs and resumes without duplicate imports', async () => {
  let failed = false;
  const f = fixture({ existing: ['existing'], pages: [{ ids: ['existing','a','b','c'] }], behavior: {
    importOne: async id => { if (id === 'b' && !failed) { failed = true; throw quotaError; } }
  }});
  const first = await f.batch();
  assert.equal(first.status, 'backoff'); assert.equal(first.imported, 1);
  assert.deepEqual(f.state.pending, ['b','c']); assert.equal(f.checkpoint, null);
  const before = f.calls.length;
  assert.equal((await f.batch()).status, 'backoff');
  assert.equal(f.calls.length, before);
  f.advance(MIN_RETRY_MS + 1);
  assert.equal((await f.batch()).imported, 2);
  assert.deepEqual([...f.seen], ['existing','a','b','c']);
  assert.equal(f.checkpoint, '1000');
  assert.deepEqual(f.calls.filter(x => x[0]==='import').map(x=>x[1]), ['existing','a','b','b','c']);
});

test('Gmail rate limits: retry after the minute rolls over, a little longer each time, at most 5 minutes', async () => {
  const f = fixture({ pages: [{ ids: ['a'] }], behavior: { importOne: async () => { throw quotaError; } } });
  const delays = [];
  for (let i = 0; i < 7; i++) { await f.batch(); const ms = f.state.notBefore - f.d.now(); delays.push(ms); f.advance(ms + 1); }
  assert.deepEqual(delays, [65000, 125000, 185000, 245000, 300000, 300000, 300000]);
  assert.equal(retryDelay(100), 900000);
  assert.equal(isQuotaError({ response: { status: 403, data: { error: { errors: [{ reason: 'userRateLimitExceeded' }] } } } }), true);
  assert.equal(isQuotaError({ code: 401, message: 'Unauthorized' }), false);
});

test('time budget stops safely and preserves pending messages', async () => {
  const f = fixture({ pages: [{ ids: ['a','b','c'] }], behavior: {
    importOne: async (id, ctx) => { ctx.advance(12000); }
  }});
  const result = await f.batch(40, 30000);
  assert.equal(result.imported, 2); assert.equal(result.status, 'pending');
  assert.deepEqual(f.state.pending, ['c']); assert.equal(f.checkpoint, null);
  f.advance(MIN_RETRY_MS + 1);
  assert.equal((await f.batch()).status, 'complete');
});

test('incremental history does not advance to the next cursor until every page is processed', async () => {
  const f = fixture({ mailbox: { history_id: '50' }, pages: [
    { ids: ['a','a','b'], nextPageToken: '1', historyId: '60' },
    { ids: ['b','c'], historyId: '70' }
  ]});
  assert.equal((await f.batch(2)).status, 'pending');
  assert.equal(f.checkpoint, '50');
  f.advance(MIN_RETRY_MS + 1);
  assert.equal((await f.batch()).status, 'complete');
  assert.equal(f.checkpoint, '70');
  assert.deepEqual([...f.seen], ['a','b','c']);
  assert.ok(f.calls.filter(x => x[0] === 'list').every(x => x[2] === '50'));
});

test('expired history cursor catches up with a search since the last good sync (no full re-import)', async () => {
  const previous = new Date(1790000000000).toISOString();
  const f = fixture({ mailbox: { history_id: '10', last_synced_at: previous }, behavior: {
    list: async s => { throw Object.assign(new Error('not found'), { response: { status: 404 } }); }
  }});
  f.d.listQuery = async (q, token) => { f.calls.push(['query', q, token]); return { ids: ['a', 'b'] }; };
  const first = await f.batch();
  assert.equal(first.status, 'complete', 'the catch-up finished in the same run');
  assert.match(first.message, /missed mail was found/);
  assert.equal(f.state.mode, 'history');
  assert.equal(f.state.baseHistoryId, '1000', 'continues from Gmail\'s current cursor');
  assert.equal(f.checkpoint, '1000');
  assert.match(f.calls.find(c => c[0] === 'query')[1], /after:1789996400 /, 'search starts an hour before the last good sync');
  assert.deepEqual([...f.seen], ['a', 'b'], 'the missed mail is fetched in the same run');
  assert.equal(f.state.gap, null);
  f.advance(MIN_RETRY_MS + 1);
  f.d.list = async () => ({ ids: [], historyId: '1001' });
  assert.equal((await f.batch()).status, 'complete');
  assert.deepEqual([...f.seen], ['a', 'b']);
});

test('expired page token restarts safely and never skips remaining pages', async () => {
  let expired = false;
  const f = fixture({ behavior: { list: async s => {
    if (!s.pageToken) return { ids: ['a'], nextPageToken: '1' };
    if (!expired) { expired = true; throw Object.assign(new Error('invalid page token'), { code: 400 }); }
    return { ids: ['b'] };
  }}});
  const first = await f.batch();
  assert.equal(first.status, 'pending'); assert.equal(f.checkpoint, null);
  assert.equal(f.state.pageToken, null);
  f.advance(MIN_RETRY_MS + 1);
  assert.equal((await f.batch()).status, 'complete');
  assert.deepEqual([...f.seen], ['a','b']);
});

test('database/import failure retains ID and does not advance checkpoint', async () => {
  let failed = false;
  const f = fixture({ pages: [{ ids: ['a','b'] }], behavior: {
    importOne: async id => { if (id==='a' && !failed) { failed = true; throw new Error('database unavailable'); } }
  }});
  assert.equal((await f.batch()).status, 'error');
  assert.deepEqual(f.state.pending, ['a','b']);
  assert.equal(f.checkpoint, null);
  f.advance(MIN_RETRY_MS + 1);
  assert.equal((await f.batch()).status, 'complete');
  assert.deepEqual([...f.seen], ['a','b']);
});

test('empty mailbox completes and persists valid history cursor', async () => {
  const f = fixture({ pages: [{ ids: [] }] });
  const result = await f.batch();
  assert.equal(result.status,'complete'); assert.equal(result.imported,0);
  assert.deepEqual(f.completed,['1000']);
});

test('large backlog is bounded to the per-batch message cap', async () => {
  const f = fixture({ pages: [{ ids: Array.from({length: MAX_MESSAGES_PER_BATCH + 60},(_,i)=>String(i)) }] });
  const result = await f.batch();
  assert.equal(result.imported,MAX_MESSAGES_PER_BATCH); assert.equal(result.status,'pending');
  assert.equal(f.state.pending.length,60);
  assert.equal(f.checkpoint,null);
});

test('fixed initial time window and valid days default', () => {
  assert.match(initialQuery(1800000000000,30), /after:1797408000 before:1800000001/);
  assert.equal(getInitialDays('foo'),30); assert.equal(getInitialDays('0'),30); assert.equal(getInitialDays('7'),7);
});

// Minimal PostgREST-like stub that enforces the atomic conditional write.
function mockDB() {
  const table = new Map();
  return {
    table,
    from(name) {
      assert.equal(name, 'app_settings');
      let key, expected, value, mode = 'read';
      const builder = {
        upsert: async row => { if (!table.has(row.key)) table.set(row.key,row.value); return {error:null}; },
        select: () => builder,
        update: row => { mode='update';value=row.value;return builder; },
        eq: (col,v) => { if(col==='key') key=v;else expected=v;return builder; },
        maybeSingle: async () => {
          if (mode === 'read') return { data: table.has(key) ? {value:table.get(key)} : null, error:null };
          if (table.get(key) !== expected) return { data:null,error:null };
          table.set(key,value);return {data:{key},error:null};
        },
        then(resolve) {
          if(mode==='update' && table.get(key)===expected) table.set(key,value);
          return Promise.resolve({error:null}).then(resolve);
        }
      };
      return builder;
    }
  };
}

test('two overlapping manual/cron attempts get only one lock; owner release permits next run', async () => {
  const db = mockDB();
  const [a,b] = await Promise.all([acquireSyncLease(db),acquireSyncLease(db)]);
  assert.equal([a,b].filter(Boolean).length,1);
  const lease = a || b;
  assert.equal(await acquireSyncLease(db),null);
  await releaseSyncLease(db,lease);
  const next = await acquireSyncLease(db);
  assert.ok(next);
  await releaseSyncLease(db,lease); // stale release cannot destroy current lease
  assert.equal(await acquireSyncLease(db),null);
  await releaseSyncLease(db,next);
  assert.ok(await acquireSyncLease(db));
});

test('expired lease recovers after a crashed invocation', async () => {
  const db = mockDB();
  db.table.set('gmail_sync:global_lock',JSON.stringify({token:'old',expiresAt:Date.now()-1}));
  assert.ok(await acquireSyncLease(db));
});

// ---- New engine: history-based live pass, faster imports, catch-up and older mail ----

test('new mail is read from Gmail history during the first import, oldest first, without blocking the import', async () => {
  const backlog = Array.from({ length: 30 }, (_, i) => 'old' + i);
  const f = fixture({ pages: [{ ids: backlog.slice(0, 15), nextPageToken: '1' }, { ids: backlog.slice(15), nextPageToken: null }] });
  const hist = [];
  f.d.listHistory = async (start, token) => { hist.push(start); return start === '1000' ? { ids: ['new1', 'new2'], historyId: '1005' } : { ids: [], historyId: '1005' }; };
  await f.batch(10);
  const order = f.calls.filter(c => c[0] === 'import').map(c => c[1]);
  assert.deepEqual(order.slice(0, 2), ['new1', 'new2'], 'new mail first');
  assert.equal(f.state.live.historyId, '1005', 'live cursor moves forward once its window is done');
  assert.equal(f.checkpoint, null, 'history checkpoint waits for the whole first import');
  f.advance(MIN_RETRY_MS + 1); await f.batch(100);
  assert.equal(f.checkpoint, '1005', 'after the import, history continues from the live cursor');
  assert.equal(f.state.mode, 'history');
  assert.equal(backlog.every(id => f.seen.has(id)), true);
});

test('a flood of new mail never starves the first import, and nothing is skipped', async () => {
  // The old engine re-checked the newest 100 every run and never got to the backlog.
  const backlog = Array.from({ length: 50 }, (_, i) => 'old' + i);
  const f = fixture({ pages: [{ ids: backlog, nextPageToken: null }] });
  const flood = Array.from({ length: 700 }, (_, i) => 'n' + i);
  f.d.listHistory = async (start, token) => {
    const from = token ? Number(token) : 0;
    const next = from + 500 < flood.length ? String(from + 500) : null;
    return { ids: flood.slice(from, from + 500), nextPageToken: next, historyId: next ? undefined : '2000' };
  };
  f.d.known = async ids => new Set(ids.filter(id => f.seen.has(id)));
  let runs = 0;
  while (f.state?.mode !== 'history' && runs < 10) { await f.batch(300); f.advance(MIN_RETRY_MS + 1); runs++; }
  assert.equal(f.state.mode, 'history', 'the first import finishes');
  assert.equal(flood.every(id => f.seen.has(id)), true, 'every new email imported');
  assert.equal(backlog.every(id => f.seen.has(id)), true, 'every old email imported');
  const imports = f.calls.filter(c => c[0] === 'import').map(c => c[1]);
  assert.equal(imports.length, new Set(imports).size, 'no email fetched twice');
});

test('a mailbox stuck in the old format resumes: its start time becomes the history cursor', async () => {
  const f = fixture({ pages: [{ ids: ['a', 'b'], nextPageToken: null }] });
  // What accounting@ has saved today (version 1, time-window live pass).
  await f.d.save({ version: 1, mode: 'initial', baseHistoryId: null, targetHistoryId: '777', query: 'after:1 before:1799990000 -in:chats', pageToken: 'p9', pending: ['x1', 'x2'], lastPage: false, notBefore: 0, failures: 0, liveAfter: 1799990000000 });
  f.d.list = async s => ({ ids: ['y1'], nextPageToken: null });
  let asked;
  f.d.listHistory = async start => { asked = start; return { ids: ['live1'], historyId: '800' }; };
  await f.batch(100);
  assert.equal(asked, '777', 'reads history from when the import started');
  assert.equal(f.state.mode, 'history');
  assert.equal(f.checkpoint, '800');
  assert.deepEqual(['live1', 'x1', 'x2', 'y1'].every(id => f.seen.has(id)), true, 'its saved queue and the rest are imported');
});

test('history that expired during the first import is caught up by a search, then continues', async () => {
  const f = fixture({ pages: [{ ids: ['a'], nextPageToken: null }] });
  f.d.listHistory = async () => { throw Object.assign(new Error('gone'), { response: { status: 404 } }); };
  f.d.listQuery = async (q) => ({ ids: ['missed1', 'missed2'] });
  await f.batch(100);
  assert.equal(f.state.mode, 'history');
  assert.equal(f.state.gap, null, 'catch-up finished in the same run');
  assert.ok(['a', 'missed1', 'missed2'].every(id => f.seen.has(id)));
});

test('already-saved emails are skipped without fetching them from Gmail', async () => {
  const f = fixture({ existing: ['a', 'b'], pages: [{ ids: ['a', 'b', 'c'], nextPageToken: null }] });
  f.d.known = async ids => new Set(ids.filter(id => ['a', 'b'].includes(id)));
  await f.batch();
  assert.deepEqual(f.calls.filter(c => c[0] === 'import').map(c => c[1]), ['c']);
});

test('imports run several at a time; a failure keeps that email and everything after it', async () => {
  let active = 0, peak = 0, failOnce = true;
  const f = fixture({ pages: [{ ids: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'], nextPageToken: null }], behavior: {
    importOne: async id => { active++; peak = Math.max(peak, active); await new Promise(r => setTimeout(r, 5)); active--;
      if (id === 'c' && failOnce) { failOnce = false; throw quotaError; } }
  }});
  const r = await f.batch(100, 45000, { concurrency: 4 });
  assert.equal(peak, 4);
  assert.equal(r.status, 'backoff');
  assert.deepEqual(f.state.pending, ['c', 'e', 'f', 'g', 'h'], 'the failed one and the rest stay queued');
  assert.equal(['a', 'b', 'd'].every(id => f.seen.has(id)), true);
  f.advance(MIN_RETRY_MS + 1);
  assert.equal((await f.batch(100, 45000, { concurrency: 4 })).status, 'complete');
  assert.equal(f.seen.size, 8);
});

test('a quick check only reads new mail, and is not held back by the normal pause', async () => {
  const f = fixture({ mailbox: { history_id: '50' }, pages: [{ ids: ['n1'], historyId: '60' }] });
  await f.batch();                               // normal run sets the pause
  f.d.list = async () => ({ ids: ['n2'], historyId: '70' });
  const q = await f.batch(100, 25000, { quick: true });
  assert.equal(q.status, 'complete');
  assert.equal(f.seen.has('n2'), true);
  assert.equal(f.checkpoint, '70');
});

test('a quick check during the first import brings new mail first, then helps the import along', async () => {
  const f = fixture({ pages: [{ ids: ['old1', 'old2'], nextPageToken: null }] });
  f.d.listHistory = async () => ({ ids: ['new1'], historyId: '1001' });
  await f.batch(100, 25000, { quick: true });
  const order = f.calls.filter(c => c[0] === 'import').map(c => c[1]);
  assert.deepEqual(order, ['new1', 'old1', 'old2']);
  assert.equal(f.state.mode, 'history');
});

test('an older-mail import started before this update is stopped, nothing else changes', async () => {
  const f = fixture({ mailbox: { history_id: '50' }, pages: [{ ids: [], historyId: '55' }] });
  await f.d.save({ version: 2, mode: 'history', baseHistoryId: '50', targetHistoryId: null, query: null, pageToken: null, pending: [], lastPage: false, notBefore: 0, failures: 0, reconciledAt: 1800000000000, coveredDays: 30,
    older: { query: 'after:0 before:1790000001 -in:chats', pageToken: null, pending: ['o1'], lastPage: false, label: 'everything' }, imported: 7 });
  f.d.listQuery = async () => { throw new Error('older mail must not be searched'); };
  const r = await f.batch();
  assert.equal(r.status, 'complete');
  assert.equal(f.seen.has('o1'), false);
  assert.equal(f.state.older, null);
  assert.equal(f.checkpoint, '55');
});

// ---- Newest first: the latest email always shows, whatever else is going on ----
const withNewest = (f, newest, saved = []) => {
  const db = new Set(saved);
  f.d.listNewest = async () => { f.calls.push(['newest']); return newest; };
  f.d.known = async ids => new Set(ids.filter(id => db.has(id) || f.seen.has(id)));
  return db;
};

test('newest: during a huge first import, the latest emails are imported first, newest first', async () => {
  const f = fixture({ pages: [{ ids: Array.from({ length: 250 }, (_, i) => 'old' + i), nextPageToken: '1' }] });
  f.d.listHistory = async () => ({ ids: Array.from({ length: 300 }, (_, i) => 'h' + i), nextPageToken: 'more', historyId: '2000' });
  withNewest(f, ['n3', 'n2', 'n1']);
  await f.batch(20);
  const imports = f.calls.filter(c => c[0] === 'import').map(c => c[1]);
  assert.deepEqual(imports.slice(0, 3), ['n3', 'n2', 'n1'], 'the three newest emails come before anything else');
  assert.equal(f.calls.findIndex(c => c[0] === 'newest') < f.calls.findIndex(c => c[0] === 'import'), true);
});

test('newest: a quick check (Triage open) during the first import still brings the latest email', async () => {
  const f = fixture({ pages: [{ ids: ['old1', 'old2', 'old3'], nextPageToken: '1' }, { ids: ['old4'] }] });
  f.d.listHistory = async () => ({ ids: [], historyId: '1000' });
  withNewest(f, ['latest']);
  await f.batch(2); // the import starts and is still running
  assert.equal(f.state.mode, 'initial');
  assert.equal(f.state.failures, 0);
  f.d.listNewest = async () => ['brand-new', 'latest'];
  const r = await f.batch(MAX_MESSAGES_PER_BATCH, 22000, { quick: true });
  assert.equal(f.seen.has('brand-new'), true);
  assert.equal(f.calls.filter(c => c[0] === 'import' && c[1] === 'latest').length, 1, 'an email already saved is never fetched again');
  assert.equal(f.calls.filter(c => c[0] === 'import')[2][1], 'brand-new', 'the new email comes before the rest of the import');
});

test('newest: already-saved emails cost no Gmail fetch', async () => {
  const f = fixture({ mailbox: { history_id: '50' }, pages: [{ ids: [], historyId: '51' }] });
  withNewest(f, ['a', 'b', 'c'], ['a', 'b', 'c']);
  await f.batch();
  assert.equal(f.calls.filter(c => c[0] === 'import').length, 0);
});

test('newest: one broken email is retained for retry while other emails continue', async () => {
  let bad = true;
  const f = fixture({ mailbox: { history_id: '50' }, pages: [{ ids: [], historyId: '51' }], behavior: {
    importOne: async id => { if (id === 'bad' && bad) throw new Error('cannot parse'); }
  }});
  withNewest(f, ['x1', 'bad', 'x2']);
  const r = await f.batch();
  assert.equal(r.status, 'pending');
  assert.equal(f.seen.has('x1') && f.seen.has('x2'), true);
  assert.equal(f.checkpoint, '51');
  assert.ok(f.state.deferred.bad, 'failed message ID survives the completed history pass');
  bad = false;
  f.advance(MIN_RETRY_MS + 1);
  assert.equal((await f.batch()).status, 'complete');
  assert.equal(f.seen.has('bad'), true);
  assert.equal(Object.keys(f.state.deferred).length, 0);
});

test('newest: a Gmail rate limit pauses the run safely', async () => {
  const f = fixture({ mailbox: { history_id: '50' }, pages: [{ ids: [], historyId: '51' }], behavior: {
    importOne: async () => { throw Object.assign(new Error('Quota exceeded'), { code: 429 }); }
  }});
  withNewest(f, ['x1']);
  const r = await f.batch();
  assert.equal(r.status, 'backoff');
  assert.equal(f.checkpoint, '50', 'the history cursor does not move');
});

test('plain-language progress for Settings', () => {
  assert.equal(progressNote({ mode: 'initial', imported: 2340 }), 'Importing recent mail · 2,340 imported so far');
  assert.equal(progressNote({ mode: 'history', gap: { query: 'x' } }), 'Catching up on missed mail');
  assert.equal(progressNote({ mode: 'history' }), null);
});

test('repeatedly failing message is deferred, not discarded, and can later recover', async () => {
  let broken = true;
  const f = fixture({ pages: [{ ids: ['a', 'broken', 'c'] }], behavior: {
    importOne: async id => { if (id === 'broken' && broken) throw new Error('Invalid message format'); }
  }});
  const results = [];
  for (let run = 0; run < 3; run++) { results.push((await f.batch()).status); f.advance(60 * 60_000); }
  assert.deepEqual(results, ['error', 'error', 'pending']);
  assert.equal(f.seen.has('a') && f.seen.has('c'), true);
  assert.ok(f.state.deferred.broken, 'the exact failed ID is persisted');
  assert.equal(f.checkpoint, '1000');
  broken = false;
  assert.equal((await f.batch()).status, 'complete');
  assert.ok(f.seen.has('broken'));
  assert.equal(Object.keys(f.state.deferred).length, 0);
});

test('rate limits and network blips never count towards skipping an email', async () => {
  let n = 0;
  const f = fixture({ pages: [{ ids: ['a'] }], behavior: {
    importOne: async () => { if (n++ < 5) throw Object.assign(new Error('Quota exceeded'), { code: 429 }); }
  }});
  for (let run = 0; run < 6; run++) { await f.batch(); f.advance(24 * 60 * 60_000); }
  assert.equal(f.seen.has('a'), true);
});

test('after a failure, a quick check still brings the newest mail but leaves the rest for the retry', async () => {
  const f = fixture({ mailbox: { history_id: '50' }, behavior: {
    list: async () => { throw new Error('database unavailable'); }
  }});
  const saved = new Set();
  f.d.known = async ids => new Set(ids.filter(id => saved.has(id) || f.seen.has(id)));
  f.d.listNewest = async () => ['old-news'];
  assert.equal((await f.batch()).status, 'error');
  f.d.listNewest = async () => ['LATEST', 'old-news'];
  const r = await f.batch(MAX_MESSAGES_PER_BATCH, 22000, { quick: true });
  assert.equal(f.seen.has('LATEST'), true);
  assert.equal(r.retrying, true);
  assert.equal(f.state.failures, 1, 'the retry is still pending');
  assert.equal(f.checkpoint, '50');
});

test('after a Gmail rate limit, even quick checks wait', async () => {
  const f = fixture({ mailbox: { history_id: '50' }, behavior: {
    list: async () => { throw Object.assign(new Error('Quota exceeded'), { code: 429 }); }
  }});
  f.d.listNewest = async () => [];
  assert.equal((await f.batch()).status, 'backoff');
  f.d.listNewest = async () => ['LATEST'];
  const r = await f.batch(MAX_MESSAGES_PER_BATCH, 22000, { quick: true });
  assert.equal(r.status, 'backoff');
  assert.equal(f.seen.has('LATEST'), false);
});

// ---- Gmail's per-mailbox limit (6,000 units a minute; a full email costs 60) ----
test("pacing: one run never uses more than its share of Gmail's minute, and ends quietly", async () => {
  const ids = Array.from({ length: 400 }, (_, i) => 'm' + i);
  const f = fixture({ pages: [{ ids }] });
  const r = await f.batch(MAX_MESSAGES_PER_BATCH, 45000, { unitsPerMinute: SYNC_UNITS_PER_MINUTE, concurrency: 4 });
  assert.equal(r.status, 'pending', 'not an error, not a pause');
  assert.equal(f.state.failures, 0);
  const units = f.state.usage.reduce((a, [, u]) => a + u, 0);
  assert.ok(units <= SYNC_UNITS_PER_MINUTE - NEWEST_RESERVE, `used ${units}`);
  assert.equal(f.seen.size, Math.floor((SYNC_UNITS_PER_MINUTE - NEWEST_RESERVE - GMAIL_COST.profile - GMAIL_COST.list) / GMAIL_COST.get));
});

test('pacing: with a longer run it waits for the minute to roll over instead of hitting the limit', async () => {
  const ids = Array.from({ length: 150 }, (_, i) => 'm' + i);
  const f = fixture({ pages: [{ ids }] });
  const r = await f.batch(MAX_MESSAGES_PER_BATCH, 200000, { unitsPerMinute: SYNC_UNITS_PER_MINUTE, concurrency: 4 });
  assert.equal(r.status, 'complete');
  assert.equal(f.seen.size, 150);
  assert.ok(f.calls.some(c => c[0] === 'wait'));
});

test('pacing: the usage is remembered between runs, and the next minute carries on', async () => {
  const ids = Array.from({ length: 200 }, (_, i) => 'm' + i);
  const f = fixture({ pages: [{ ids }] });
  const opt = { unitsPerMinute: SYNC_UNITS_PER_MINUTE, concurrency: 4 };
  await f.batch(MAX_MESSAGES_PER_BATCH, 45000, opt);
  const first = f.seen.size;
  f.advance(MIN_RETRY_MS + 1);              // the cron comes back a little later
  f.advance(-MIN_RETRY_MS + 5000);          // ... but pretend only 5 s passed: still the same minute
  await f.batch(MAX_MESSAGES_PER_BATCH, 45000, { ...opt, quick: true });
  assert.equal(f.seen.size, first, 'nothing more in the same minute');
  f.advance(61_000);
  await f.batch(MAX_MESSAGES_PER_BATCH, 45000, { ...opt, quick: true });
  assert.ok(f.seen.size > first);
});

test('pacing: the newest mail still gets in when the import has used its share', async () => {
  const ids = Array.from({ length: 300 }, (_, i) => 'old' + i);
  const f = fixture({ pages: [{ ids }] });
  const opt = { unitsPerMinute: SYNC_UNITS_PER_MINUTE, concurrency: 4 };
  await f.batch(MAX_MESSAGES_PER_BATCH, 45000, opt);
  f.d.listNewest = async () => ['LATEST'];
  f.d.known = async xs => new Set(xs.filter(x => f.seen.has(x)));
  await f.batch(MAX_MESSAGES_PER_BATCH, 22000, { ...opt, quick: true });
  assert.equal(f.seen.has('LATEST'), true);
});

test('after a Gmail rate limit the retry is about a minute later, not many minutes', async () => {
  const f = fixture({ pages: [{ ids: ['a'] }], behavior: {
    importOne: async () => { throw Object.assign(new Error('User rate limit exceeded'), { code: 403 }); }
  }});
  const before = 1800000000000;
  const r = await f.batch();
  assert.equal(r.status, 'backoff');
  assert.ok(f.state.notBefore - before <= 70_000, `retry in ${(f.state.notBefore - before) / 1000}s`);
});



test('pacing: successful history completion retains rolling quota across an immediate quick check', async () => {
  const f = fixture({ mailbox: { history_id: '50' }, pages: [{ ids: Array.from({length:70}, (_,i) => 'a'+i), historyId:'51' }] });
  const opt = { unitsPerMinute: SYNC_UNITS_PER_MINUTE, concurrency: 4 };
  assert.equal((await f.batch(600, 45000, opt)).status, 'complete');
  const used = f.state.usage.reduce((sum, [,units]) => sum+units, 0);
  assert.ok(used >= 70 * GMAIL_COST.get, 'completion keeps the actual quota reservations');
  f.d.list = async () => ({ids:Array.from({length:40},(_,i)=>'b'+i), historyId:'52'});
  f.advance(1000);
  const r = await f.batch(600, 22000, {...opt, quick: true});
  assert.equal(r.status, 'pending');
  assert.ok(f.state.usage.reduce((sum,[,units]) => sum+units,0) <= SYNC_UNITS_PER_MINUTE);
  assert.ok(f.state.pending.length > 0);
  assert.equal(f.checkpoint, '51', 'the rest is queued, not missed');
});

test('pacing: quota reservation is durable before sending each request', async () => {
  const f = fixture({ pages: [{ids:['a','b']}] });
  const importOne = f.d.importOne;
  f.d.importOne = async id => {
    assert.ok(f.state.usage.reduce((sum,[,units]) => sum+units,0) >= GMAIL_COST.profile + GMAIL_COST.list + 2*GMAIL_COST.get,
      'quota is recorded before the request can consume it');
    return importOne(id);
  };
  assert.equal((await f.batch(100,45000,{concurrency:2,unitsPerMinute:SYNC_UNITS_PER_MINUTE})).status,'complete');
});

test('a cooldown alone is not a successful Gmail check', async () => {
  const f = fixture({pages:[{ids:['a']}]});
  const first = await f.batch();
  assert.equal(first.checked,true);
  const waiting = await f.batch();
  assert.equal(waiting.status,'pending');
  assert.equal(waiting.checked,false);
});

test('Gmail Retry-After is respected when the server asks for a longer pause', async () => {
  const f = fixture({pages:[{ids:['a']}],behavior:{
    importOne: async () => { throw Object.assign(new Error('User rate limit exceeded'),{response:{status:429,headers:{'retry-after':'180'}}}); }
  }});
  const r = await f.batch();
  assert.equal(r.status,'backoff');
  assert.equal(f.state.notBefore,1800000180000);
});

test('new credential clears authorization backoff, preserves all unfinished work and keeps quota pacing', async () => {
  const { freshState, prepareStateForToken } = await import('../lib/sync-engine.ts');
  const old = '2026-12-29T04:00:00.000Z', current = '2026-12-31T05:56:03.130Z';
  const s = { ...freshState({history_id: '123'}), authTokenUpdatedAt: old, notBefore: 999, failures: 8,
    pending: ['a','b'], pageToken: 'next', deferred: { c: { failures: 2, retryAt: 123 } },
    usage: [[123, 60]], gap: { query:'before:123', pending:['d'], pageToken:null, lastPage:false } };
  const recovered = prepareStateForToken(s, current, old, 'invalid_grant');
  assert.equal(recovered.notBefore, 0);
  assert.equal(recovered.failures, 0);
  assert.equal(recovered.authTokenUpdatedAt, current);
  for (const key of ['baseHistoryId','pending','pageToken','deferred','usage','gap']) assert.deepEqual(recovered[key], s[key]);
  assert.equal(prepareStateForToken(recovered, current, old, 'invalid_grant'), recovered);
  const paced = prepareStateForToken({...s, quota: true}, current, old, 'invalid_grant');
  assert.equal(paced.notBefore, 999);
  assert.equal(paced.quota, true);
  const {authTokenUpdatedAt, ...legacy} = s;
  assert.equal(prepareStateForToken(legacy, current, old, 'invalid_grant').notBefore, 0);
  assert.equal(prepareStateForToken(legacy, old, current, 'network error').notBefore, 999);
});

test('invalid_grant is not treated as an expired page token or individual failing email', async () => {
  const authError = Object.assign(new Error('invalid_grant'), {response:{status:400,data:{error:'invalid_grant',error_subtype:'invalid_rapt'}}});
  let fail = false;
  const f = fixture({ mailbox: {history_id:'123'}, behavior: { list: s => {
    if (s.pageToken && fail) throw authError;
    return s.pageToken ? {ids:['b'],historyId:'124'} : {ids:['a'],nextPageToken:'1'};
  }}});
  await f.batch(1);
  assert.equal(f.state.pageToken, '1');
  fail = true; f.advance(MIN_RETRY_MS+1);
  const out = await f.batch();
  assert.equal(out.status, 'error');
  assert.match(out.message, /invalid_rapt/);
  assert.equal(f.state.pageToken, '1');
  assert.equal(f.checkpoint, '123');
  const g = fixture({pages:[{ids:['a']}],behavior:{importOne:async()=>{throw authError;}}});
  await g.batch();
  assert.deepEqual(g.state.pending, ['a']);
  assert.equal(g.state.tries?.a, undefined);
});

test('Google diagnostics do not disclose raw response, token or error description', async () => {
  const { safeGoogleAuthCode } = await import('../lib/sync-engine.ts');
  assert.equal(safeGoogleAuthCode({response:{status:400,data:{error:'invalid_grant',error_subtype:'invalid_rapt',refresh_token:'secret',error_description:'secret'}}}), 'invalid_grant:invalid_rapt');
  assert.equal(safeGoogleAuthCode({response:{status:401,data:{error:'secret-token'}}}), 'http_401');
  assert.equal(safeGoogleAuthCode(new Error('some secret')), 'google_request_failed');
});


test('the current stored token revision is authoritative even if its timestamp goes backwards', async () => {
  const { freshState, prepareStateForToken } = await import('../lib/sync-engine.ts');
  const state = {...freshState({history_id:'123'}), authTokenUpdatedAt:'2026-12-31T06:23:00.001Z', notBefore:999, failures:3, pending:['unsaved']};
  const revision = '2026-12-31T06:23:00.000Z';
  const next = prepareStateForToken(state, revision, null, 'invalid_grant');
  assert.equal(next.authTokenUpdatedAt, revision);
  assert.equal(next.notBefore, 0);
  assert.deepEqual(next.pending, ['unsaved']);
});
