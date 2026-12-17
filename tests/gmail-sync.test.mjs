import test from 'node:test';
import assert from 'node:assert/strict';
import {
  runMailboxBatch, MAX_MESSAGES_PER_BATCH, MIN_RETRY_MS, retryDelay,
  isQuotaError, initialQuery, getInitialDays, LIVE_PAGE_SIZE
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
    batch: (cap = MAX_MESSAGES_PER_BATCH, ms = 45000) => runMailboxBatch(mailbox, d, now + ms, 30, cap)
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

test('expired history cursor reinitializes without advancing and covers old sync date', async () => {
  const previous = new Date(1790000000000).toISOString();
  const f = fixture({ mailbox: { history_id: '10', last_synced_at: previous }, behavior: {
    list: async s => {
      if (s.mode === 'history') throw Object.assign(new Error('not found'), { response: { status: 404 } });
      return { ids: ['a'] };
    }
  }});
  assert.equal((await f.batch()).status, 'pending');
  assert.equal(f.checkpoint, '10');
  assert.equal(f.state.mode, 'initial');
  f.advance(MIN_RETRY_MS + 1);
  assert.equal((await f.batch()).status, 'complete');
  const query = f.calls.find(x => x[0]==='list' && x[1]==='initial')[4];
  assert.ok(query.includes('after:1789999940'));
  assert.equal(f.checkpoint, '1000');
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

test('new mail is imported first while an initial backfill is still running', async () => {
  const backlog = Array.from({length: 300}, (_, i) => 'old' + i);
  const f = fixture({ pages: [{ ids: backlog.slice(0,100), nextPageToken: '1' }, { ids: backlog.slice(100,200), nextPageToken: '2' }, { ids: backlog.slice(200), nextPageToken: null }] });
  let recent = [];
  const afters = [];
  f.d.listRecent = async after => { afters.push(after); return recent; };
  await f.batch(10);                       // starts the backfill
  const firstAfter = f.state.liveAfter;
  assert.ok(firstAfter > 0);
  recent = ['new2', 'new1'];               // newest first, as Gmail returns them
  f.advance(MIN_RETRY_MS + 1);
  await f.batch(10);
  assert.ok(f.seen.has('new1') && f.seen.has('new2'), 'new mail imported during backfill');
  const order = f.calls.filter(c => c[0] === 'import').map(c => c[1]);
  assert.ok(order.indexOf('new1') < order.indexOf('new2'), 'oldest of the new mail first');
  assert.ok(f.state.liveAfter >= firstAfter, 'live window advances after a complete page');
  assert.equal(f.checkpoint, null, 'history checkpoint waits for the whole backfill');
});

test('a full page of new mail keeps the live window so nothing is skipped', async () => {
  const f = fixture({ pages: [{ ids: ['a'], nextPageToken: '1' }, { ids: ['b'], nextPageToken: null }] });
  const flood = Array.from({length: LIVE_PAGE_SIZE}, (_, i) => 'n' + i);
  f.d.listRecent = async () => flood;
  await f.batch(5);
  const after = f.state.liveAfter;
  f.advance(MIN_RETRY_MS + 1);
  await f.batch(5);
  assert.equal(f.state.liveAfter, after);
});

test('a backfill saved before this update derives its live window from the query', async () => {
  const f = fixture({ pages: [{ ids: ['a','b','c'], nextPageToken: '1' }, { ids: ['d'], nextPageToken: null }] });
  await f.batch(1);
  const s = f.state; delete s.liveAfter;
  await f.d.save(s);
  let asked = null;
  f.d.listRecent = async after => { asked = after; return []; };
  f.advance(MIN_RETRY_MS + 1);
  await f.batch(1);
  assert.ok(asked !== null && asked > 0);
});
