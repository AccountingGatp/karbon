import test from 'node:test';
import assert from 'node:assert/strict';
import {
  runMailboxBatch, MAX_MESSAGES_PER_BATCH, MIN_RETRY_MS, retryDelay,
  isQuotaError, initialQuery, getInitialDays, olderJob, progressNote
} from '../lib/sync-engine.ts';
import { acquireSyncLease, releaseSyncLease } from '../lib/sync-store.ts';

const quotaError = Object.assign(new Error("Quota exceeded for quota metric 'Total Query Cost'"), { code: 403 });
const clone = v => structuredClone(v);
function fixture({ mailbox = {}, pages = [], existing = [], behavior = {} } = {}) {
  let now = 1800000000000, persisted = null, checkpoint = mailbox.history_id || null;
  const seen = new Set(existing), calls = [], completed = [], saved = [];
  const d = {
    now: () => now,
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
    batch: (cap = MAX_MESSAGES_PER_BATCH, ms = 45000, extra = {}) => runMailboxBatch(mailbox, d, now + ms, 30, { maxMessages: cap, concurrency: 1, ...extra })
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

test('consecutive quota failures increase delay with a cap', async () => {
  const f = fixture({ pages: [{ ids: ['a'] }], behavior: { importOne: async () => { throw quotaError; } } });
  await f.batch(); const first = f.state.notBefore - f.d.now();
  f.advance(first + 1); await f.batch(); const second = f.state.notBefore - f.d.now();
  assert.equal(first, MIN_RETRY_MS); assert.equal(second, first * 2);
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

test('a quick check during the first import does not touch the long import', async () => {
  const f = fixture({ pages: [{ ids: ['old1', 'old2'], nextPageToken: null }] });
  f.d.listHistory = async () => ({ ids: ['new1'], historyId: '1001' });
  await f.batch(100, 25000, { quick: true });
  assert.equal(f.seen.has('new1'), true);
  assert.equal(f.seen.has('old1'), false);
  assert.equal(f.state.mode, 'initial');
});

test('older mail imports in the background after the mailbox is live, then stops', async () => {
  const f = fixture({ mailbox: { history_id: '50' }, pages: [{ ids: [], historyId: '55' }] });
  await f.d.save({ version: 2, mode: 'history', baseHistoryId: '50', targetHistoryId: null, query: null, pageToken: null, pending: [], lastPage: false, notBefore: 0, failures: 0,
    older: olderJob(0, 1790000000000, 'everything'), imported: 0 });
  const pages = { null: { ids: ['o1', 'o2'], nextPageToken: 't2' }, t2: { ids: ['o3'], nextPageToken: null } };
  f.d.listQuery = async (q, token) => { assert.match(q, /after:0 before:1790000001/); return pages[token]; };
  const r = await f.batch();
  assert.equal(r.status, 'complete');
  assert.equal(['o1', 'o2', 'o3'].every(id => f.seen.has(id)), true);
  assert.equal(f.state.older, null);
  assert.equal(f.checkpoint, '55');
});

test('plain-language progress for Settings', () => {
  assert.equal(progressNote({ mode: 'initial', imported: 2340 }), 'Importing recent mail · 2,340 imported so far');
  assert.equal(progressNote({ mode: 'history', gap: { query: 'x' } }), 'Catching up on missed mail');
  assert.equal(progressNote({ mode: 'history', older: { query: 'x', label: 'last year' }, imported: 12 }), 'Importing older mail (last year) · 12 imported so far');
  assert.equal(progressNote({ mode: 'history' }), null);
});
