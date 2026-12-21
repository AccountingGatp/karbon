// A resumable, quota-aware mailbox import. No Gmail or database SDK dependency:
// all external operations are injected so this state machine can be tested.
//
// Every run works through up to four jobs, in this order:
//   1. live  – mail that arrived after the first import started, read from Gmail's
//              history (change log). No time windows and no page cap, so nothing is skipped
//              however busy the mailbox is.
//   2. main  – the first import (last N days), or, once that is done, the history since
//              the last completed run.
//   3. gap   – a catch-up search, only if Gmail's history ever expires.
//   4. older – older mail the team asked to import (3 months, 1 year, everything).
// Messages already in the database are filtered out before any Gmail fetch, and new ones
// are imported a few at a time in parallel. Progress is saved after every few messages,
// so a stopped server resumes exactly where it was and never imports anything twice.

export const MAX_MESSAGES_PER_BATCH = 600;
export const CONCURRENCY = 6;
export const LIST_PAGE_SIZE = 250;
/** @deprecated kept for older imports; the live pass now reads Gmail history. */
export const LIVE_PAGE_SIZE = 100;
const OVERLAP_MS = 60 * 60_000;          // catch-up searches start an hour early (imports are idempotent)
const MAX_PAGES_PER_JOB = 20;
export const MIN_RETRY_MS = 65_000;
const MAX_RETRY_MS = 15 * 60_000;
const MIN_REQUEST_TIME_MS = 10_000;

export type Job = { query: string; pageToken: string | null; pending: string[]; lastPage: boolean; label?: string };
export type LiveJob = { historyId: string; at: number; pageToken: string | null; pending: string[]; nextHistoryId: string | null; lastPage: boolean };

export type SyncState = {
  version: 1 | 2;
  mode: 'initial' | 'history';
  baseHistoryId: string | null;
  targetHistoryId: string | null;
  query: string | null;
  pageToken: string | null;
  pending: string[];
  lastPage: boolean;
  notBefore: number;
  failures: number;
  /** legacy (version 1): start of the old time-window live pass */
  liveAfter?: number | null;
  live?: LiveJob | null;
  gap?: Job | null;
  older?: Job | null;
  /** messages imported since the current first import / older import began */
  imported?: number;
  startedAt?: number;
};
export type SyncResult = {
  imported: number; processed?: number; status: 'complete' | 'pending' | 'backoff' | 'error';
  retryAt?: string; message?: string; note?: string | null;
};
export type Page = { ids: string[]; nextPageToken?: string | null; historyId?: string | null };
type Mailbox = { history_id?: string | null; last_synced_at?: string | null };
export type Dependencies = {
  now: () => number;
  load: () => Promise<SyncState | null>;
  save: (state: SyncState) => Promise<void>;
  profile: () => Promise<string>;
  /** main job: the first-import search (initial) or history since baseHistoryId (history) */
  list: (state: SyncState) => Promise<Page>;
  importOne: (id: string) => Promise<boolean>;
  complete: (historyId: string) => Promise<void>;
  /** history since a cursor (used for new mail during the first import) */
  listHistory?: (startHistoryId: string, pageToken: string | null) => Promise<Page>;
  /** a Gmail search page (catch-up and older mail) */
  listQuery?: (query: string, pageToken: string | null) => Promise<Page>;
  /** which of these Gmail message ids are already saved */
  known?: (ids: string[]) => Promise<Set<string>>;
  /** @deprecated old time-window live pass */
  listRecent?: (afterSeconds: number) => Promise<string[]>;
};
export type BatchOptions = { maxMessages?: number; concurrency?: number; quick?: boolean };

export function errorStatus(e: any): number {
  return Number(e?.response?.status || e?.status || e?.code || 0);
}
export function isQuotaError(e: any): boolean {
  const reasons = e?.response?.data?.error?.errors?.map((x: any) => x.reason).join(' ') || '';
  return errorStatus(e) === 429 ||
    /quota exceeded|rate.?limit|resource.?exhausted|too many requests/i.test(String(e?.message || e) + ' ' + reasons);
}
function isTransient(e: any): boolean {
  const status = errorStatus(e);
  return isQuotaError(e) || status >= 500 || status === 408 ||
    /ETIMEDOUT|ECONNRESET|timeout|network error/i.test(String(e?.code || '') + ' ' + String(e?.message || e));
}
export function retryDelay(failures: number): number {
  return Math.min(MAX_RETRY_MS, MIN_RETRY_MS * 2 ** Math.max(0, Math.min(10, failures - 1)));
}
export function getInitialDays(raw: string | undefined): number {
  const value = Number(raw || 30);
  return Number.isFinite(value) && value >= 1 ? Math.floor(value) : 30;
}
const SEARCH_TAIL = '-in:chats -in:spam -in:trash';
export const searchBetween = (afterMs: number, beforeMs: number) =>
  `after:${Math.max(0, Math.floor(afterMs / 1000))} before:${Math.floor(beforeMs / 1000) + 1} ${SEARCH_TAIL}`;

export function freshState(mailbox: Mailbox): SyncState {
  const history = mailbox.history_id || null;
  return {
    version: 2, mode: history ? 'history' : 'initial', baseHistoryId: history,
    targetHistoryId: null, query: null, pageToken: null, pending: [],
    lastPage: false, notBefore: 0, failures: 0, live: null, gap: null, older: null, imported: 0
  };
}
// Old saved states keep working: their live window start becomes a history cursor.
function liveStartFromQuery(query: string | null): number | null {
  const m = /before:(\d+)/.exec(query || '');
  return m ? (Number(m[1]) - 1) * 1000 : null;
}
export function initialQuery(now: number, days: number, previousSync?: string | null) {
  const last = previousSync ? Date.parse(previousSync) : NaN;
  // If Gmail's history cursor expired, include all time since the last successful sync.
  const start = Math.min(now - days * 86_400_000, Number.isFinite(last) ? last - 60_000 : now);
  return searchBetween(start, now);
}
const expired = (e: any) => errorStatus(e) === 404;

// A plain-language line for Settings.
export function progressNote(s: SyncState): string | null {
  const n = (s.imported || 0).toLocaleString('en-IN');
  if (s.mode === 'initial') return `Importing recent mail · ${n} imported so far`;
  if (s.gap) return 'Catching up on missed mail';
  if (s.older) return `Importing older mail${s.older.label ? ` (${s.older.label})` : ''} · ${n} imported so far`;
  return null;
}

export async function runMailboxBatch(
  mailbox: Mailbox, d: Dependencies, deadline: number, days = 30,
  maxMessagesOrOptions: number | BatchOptions = MAX_MESSAGES_PER_BATCH
): Promise<SyncResult> {
  const opts: BatchOptions = typeof maxMessagesOrOptions === 'number' ? { maxMessages: maxMessagesOrOptions } : maxMessagesOrOptions;
  const maxMessages = opts.maxMessages ?? MAX_MESSAGES_PER_BATCH;
  const concurrency = Math.max(1, opts.concurrency ?? CONCURRENCY);
  let state = await d.load() || freshState(mailbox);
  if (state.version !== 2) state = { ...state, version: 2 };
  let imported = 0, attempted = 0;
  const enoughTime = () => d.now() + MIN_REQUEST_TIME_MS < deadline;
  const room = () => enoughTime() && attempted < maxMessages;
  const result = (status: SyncResult['status'], message?: string): SyncResult => ({
    imported, processed: attempted, status, note: progressNote(state),
    ...(status !== 'complete' ? { retryAt: new Date(state.notBefore).toISOString() } : {}), ...(message ? { message } : {})
  });
  // Quick checks (Triage opened, Gmail push) skip the normal pause, but never right after a failure.
  if (state.notBefore > d.now() && !(opts.quick && !state.failures)) return result(state.failures ? 'backoff' : 'pending',
    state.failures ? 'Waiting before the next automatic retry.' : undefined);
  if (!enoughTime()) return result('pending');
  if (!opts.quick) {
    // Cooldown is durable even if the server stops this invocation.
    state.notBefore = d.now() + MIN_RETRY_MS;
    await d.save(state);
  }

  // Import the front of a job's queue, a few at a time. Only successful (or intentionally
  // skipped) messages leave the queue; a failure keeps it and everything after it.
  const drainPending = async (job: { pending: string[] }) => {
    while (job.pending.length && room()) {
      const chunk = job.pending.slice(0, Math.min(concurrency, maxMessages - attempted));
      const results = await Promise.allSettled(chunk.map(id => d.importOne(id)));
      const keep: string[] = [];
      let failure: any = null;
      results.forEach((r, i) => {
        if (r.status === 'fulfilled') { if (r.value) { imported++; state.imported = (state.imported || 0) + 1; } }
        else { keep.push(chunk[i]); failure = failure || r.reason; }
      });
      attempted += chunk.length;
      job.pending = [...keep, ...job.pending.slice(chunk.length)];
      if (!failure) state.failures = 0;
      await d.save(state);
      if (failure) throw failure;
    }
  };
  const fresh = async (ids: string[]) => {
    const unique = Array.from(new Set(ids.filter(Boolean)));
    if (!d.known || !unique.length) return unique;
    const have = await d.known(unique);
    return unique.filter(id => !have.has(id));
  };
  // Work through a paged job until it is finished, time runs out, or the cap is reached.
  // Returns true when every page and message is done.
  const runPaged = async (job: { pageToken: string | null; pending: string[]; lastPage: boolean },
    fetch: (pageToken: string | null) => Promise<Page>, onLastPage?: (p: Page) => void) => {
    let pages = 0;
    while (true) {
      await drainPending(job);
      if (job.pending.length) return false;
      if (job.lastPage) return true;
      if (!room() || pages >= MAX_PAGES_PER_JOB) return false;
      const page = await fetch(job.pageToken);
      pages++;
      job.pending = await fresh(page.ids);
      job.pageToken = page.nextPageToken || null;
      job.lastPage = !job.pageToken;
      if (job.lastPage && onLastPage) onLastPage(page);
      await d.save(state);     // persist the whole page before importing its first item
    }
  };

  try {
    // ---- first import: capture the history cursor first --------------------------
    if (state.mode === 'initial' && !state.targetHistoryId) {
      state.targetHistoryId = await d.profile();
      if (!state.targetHistoryId) throw new Error('Gmail returned no history cursor.');
      state.query = initialQuery(d.now(), days, mailbox.last_synced_at);
      state.startedAt = d.now();
      state.imported = 0;
      await d.save(state);
    }

    // ---- 1. live: new mail during the first import, from Gmail history -------------
    if (state.mode === 'initial' && d.listHistory) {
      if (!state.live) {
        const startedAt = state.startedAt || state.liveAfter || liveStartFromQuery(state.query) || d.now();
        state.live = { historyId: state.targetHistoryId!, at: startedAt, pageToken: null, pending: [], nextHistoryId: null, lastPage: false };
        delete state.liveAfter;
        await d.save(state);
      }
      const live = state.live;
      try {
        const done = await runPaged(live, token => d.listHistory!(live.historyId, token), p => { live.nextHistoryId = p.historyId || live.historyId; });
        if (done) {
          // The whole window is imported: move the cursor forward for the next run.
          live.historyId = live.nextHistoryId || live.historyId;
          live.at = d.now(); live.pageToken = null; live.lastPage = false; live.nextHistoryId = null;
          await d.save(state);
        }
      } catch (e) {
        if (!expired(e)) throw e;
        // Gmail no longer has that history: search for everything since then instead.
        state.gap = mergeGap(state.gap, live.at - OVERLAP_MS, d.now());
        const now = await d.profile();
        state.live = { historyId: now, at: d.now(), pageToken: null, pending: [], nextHistoryId: null, lastPage: false };
        await d.save(state);
      }
    }

    // ---- 2. main: the first import, or history since the last run --------------------
    let caughtUp: string | null = null;
    if (!opts.quick || state.mode === 'history') {
      let mainDone = false;
      try {
        mainDone = await runPaged(state, () => d.list(state), p => {
          if (state.mode === 'history') state.targetHistoryId = p.historyId || state.baseHistoryId;
        });
      } catch (e: any) {
        if (state.mode === 'history' && expired(e)) {
          // A stale history cursor: catch up by searching since the last good sync,
          // and continue from Gmail's current cursor. Never advance the old cursor.
          const since = Date.parse(mailbox.last_synced_at || '') || (d.now() - days * 86_400_000);
          state.gap = mergeGap(state.gap, since - OVERLAP_MS, d.now());
          state.baseHistoryId = await d.profile();
          state.pageToken = null; state.pending = []; state.lastPage = false; state.targetHistoryId = null;
          await d.complete(state.baseHistoryId);
          await d.save(state);
          caughtUp = 'Gmail history expired. Catching up with a search; nothing will be missed.';
        } else {
        if (state.pageToken && errorStatus(e) === 400 && !isQuotaError(e)) {
          // An expired pagination token is replayed from page one; saved ids make it idempotent.
          state.pageToken = null; state.lastPage = false; state.pending = []; state.failures = 0;
          await d.save(state);
          return result('pending', 'Pagination restarted safely.');
        }
        throw e;
        }
      }
      if (mainDone) {
        // Everything up to here is imported. For a first import, history continues from the
        // live cursor (everything before it is done); otherwise from this run's cursor.
        const live = state.live;
        const cursor = state.mode === 'initial'
          ? (live ? live.historyId : state.targetHistoryId)
          : state.targetHistoryId;
        if (!cursor) throw new Error('Cannot complete mail sync without a history cursor.');
        await d.complete(cursor);
        const next = freshState({ history_id: cursor });
        next.notBefore = opts.quick ? state.notBefore : Math.max(state.notBefore, d.now() + MIN_RETRY_MS);
        next.gap = state.gap || null;
        next.older = state.older || null;
        // Unfinished live work (a page in progress) is replayed by history from its cursor.
        next.imported = state.mode === 'initial' ? 0 : state.imported || 0;
        state = next;
        await d.save(state);
        if (!state.gap && !state.older) return { imported, processed: attempted, status: 'complete', note: null };
      }
    }

    // ---- 3. gap and 4. older: background jobs -------------------------------------------
    if (!opts.quick && d.listQuery) {
      for (const key of ['gap', 'older'] as const) {
        const job = state[key];
        if (!job || !room()) continue;
        const done = await runPaged(job, token => d.listQuery!(job.query, token));
        if (done) { state[key] = null; if (key === 'older') state.imported = 0; await d.save(state); }
      }
    }

    state.failures = 0;
    await d.save(state);
    const busy = state.mode === 'initial' || !!state.gap || !!state.older || state.pending.length > 0 || !!state.pageToken;
    if (busy) return result('pending', caughtUp || undefined);
    return { imported, processed: attempted, status: 'complete', note: null, ...(caughtUp ? { message: 'Gmail history had expired; missed mail was found with a search.' } : {}) };
  } catch (e: any) {
    state.failures = (state.failures || 0) + 1;
    state.notBefore = Math.max(state.notBefore, d.now() + retryDelay(state.failures));
    await d.save(state);
    if (isQuotaError(e)) return result('backoff', 'Gmail rate limit reached; import will resume automatically.');
    if (isTransient(e)) return result('backoff', 'Temporary Gmail/network error; import will resume automatically.');
    return result('error', String(e?.message || e).slice(0, 400));
  }
}

// One catch-up search covering both ranges (a new gap may overlap an unfinished one).
function mergeGap(old: Job | null | undefined, from: number, to: number): Job {
  if (old) {
    const m = /after:(\d+)/.exec(old.query);
    const start = Math.min(from, m ? Number(m[1]) * 1000 : from);
    return { query: searchBetween(start, to), pageToken: null, pending: old.pending, lastPage: false };
  }
  return { query: searchBetween(from, to), pageToken: null, pending: [], lastPage: false };
}

// Ask for older mail: everything from `fromMs` up to the oldest mail already imported.
export function olderJob(fromMs: number, beforeMs: number, label: string): Job {
  return { query: searchBetween(fromMs, beforeMs), pageToken: null, pending: [], lastPage: false, label };
}
