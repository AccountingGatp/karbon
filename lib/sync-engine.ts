// A resumable, quota-aware mailbox import. No Gmail or database SDK dependency:
// all external operations are injected so this state machine can be tested.
export const MAX_MESSAGES_PER_BATCH = 100;
// New mail checked first on every tick while an initial backfill is still running.
export const LIVE_PAGE_SIZE = 100;
const LIVE_OVERLAP_MS = 5 * 60_000;
export const MIN_RETRY_MS = 65_000;
const MAX_RETRY_MS = 15 * 60_000;
const MIN_REQUEST_TIME_MS = 10_000;

export type SyncState = {
  version: 1;
  mode: 'initial' | 'history';
  baseHistoryId: string | null;
  targetHistoryId: string | null;
  query: string | null;
  pageToken: string | null;
  pending: string[];
  lastPage: boolean;
  notBefore: number;
  failures: number;
  // Initial mode only: mail received after this time is fetched first on every tick.
  liveAfter?: number | null;
};
export type SyncResult = {
  imported: number; processed?: number; status: 'complete' | 'pending' | 'backoff' | 'error';
  retryAt?: string; message?: string;
};
type Page = { ids: string[]; nextPageToken?: string | null; historyId?: string | null };
type Mailbox = { history_id?: string | null; last_synced_at?: string | null };
type Dependencies = {
  now: () => number;
  load: () => Promise<SyncState | null>;
  save: (state: SyncState) => Promise<void>;
  profile: () => Promise<string>;
  list: (state: SyncState) => Promise<Page>;
  importOne: (id: string) => Promise<boolean>;
  complete: (historyId: string) => Promise<void>;
  // Newest message IDs received after a Unix time (seconds), newest first, at most LIVE_PAGE_SIZE.
  listRecent?: (afterSeconds: number) => Promise<string[]>;
};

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
function freshState(mailbox: Mailbox): SyncState {
  const history = mailbox.history_id || null;
  return {
    version: 1, mode: history ? 'history' : 'initial', baseHistoryId: history,
    targetHistoryId: null, query: null, pageToken: null, pending: [],
    lastPage: false, notBefore: 0, failures: 0
  };
}
function liveStartFromQuery(query: string | null): number | null {
  const m = /before:(\d+)/.exec(query || '');
  return m ? (Number(m[1]) - 1) * 1000 - LIVE_OVERLAP_MS : null;
}
export function initialQuery(now: number, days: number, previousSync?: string | null) {
  const last = previousSync ? Date.parse(previousSync) : NaN;
  // If Gmail's history cursor expired, include all time since the last successful sync.
  const start = Math.min(now - days * 86_400_000, Number.isFinite(last) ? last - 60_000 : now);
  return `after:${Math.max(0, Math.floor(start / 1000))} before:${Math.floor(now / 1000) + 1} -in:chats -in:spam -in:trash`;
}

export async function runMailboxBatch(
  mailbox: Mailbox, d: Dependencies, deadline: number, days = 30,
  maxMessages = MAX_MESSAGES_PER_BATCH
): Promise<SyncResult> {
  let state = await d.load() || freshState(mailbox);
  let imported = 0, attempted = 0, pages = 0;
  const enoughTime = () => d.now() + MIN_REQUEST_TIME_MS < deadline;
  const result = (status: SyncResult['status'], message?: string): SyncResult => ({
    imported, processed: attempted, status, ...(status !== 'complete' ? { retryAt: new Date(state.notBefore).toISOString() } : {}), ...(message ? { message } : {})
  });
  if (state.notBefore > d.now()) return result(state.failures ? 'backoff' : 'pending',
    state.failures ? 'Waiting before the next automatic retry.' : undefined);
  if (!enoughTime()) return result('pending');
  // Cooldown is durable even if Vercel terminates this invocation.
  state.notBefore = d.now() + MIN_RETRY_MS;
  await d.save(state);
  try {
    if (state.mode === 'initial' && !state.targetHistoryId) {
      state.targetHistoryId = await d.profile();
      if (!state.targetHistoryId) throw new Error('Gmail returned no history cursor.');
      state.query = initialQuery(d.now(), days, mailbox.last_synced_at);
      state.liveAfter = d.now() - LIVE_OVERLAP_MS;
      await d.save(state);
    }
    // While the backlog is imported (oldest pages last), fetch mail that arrived since
    // the backfill started so Triage never falls behind. Imports are idempotent.
    if (state.mode === 'initial' && d.listRecent && enoughTime()) {
      if (state.liveAfter == null) state.liveAfter = liveStartFromQuery(state.query);
      if (state.liveAfter != null) {
        const tickStart = d.now();
        const recent = (await d.listRecent(Math.floor(state.liveAfter / 1000))).filter(Boolean).reverse();
        let done = true;
        for (const id of recent) {
          if (!enoughTime() || attempted >= maxMessages) { done = false; break; }
          attempted++;
          if (await d.importOne(id)) imported++;
        }
        // Advance only after a complete, non-truncated page, keeping an overlap window.
        if (done && recent.length < LIVE_PAGE_SIZE) {
          state.liveAfter = Math.max(state.liveAfter, tickStart - LIVE_OVERLAP_MS);
          await d.save(state);
        }
      }
    }
    while (enoughTime() && attempted < maxMessages && pages < 5) {
      if (state.pending.length === 0) {
        if (state.lastPage) break;
        let page: Page;
        try {
          page = await d.list(state);
        } catch (e: any) {
          if (state.mode === 'history' && errorStatus(e) === 404) {
            // A stale history cursor needs a new backfill; never advance the old cursor.
            state = freshState({});
            state.notBefore = d.now() + MIN_RETRY_MS;
            await d.save(state);
            return result('pending', 'Gmail history expired. Resuming with a new backfill.');
          }
          if (state.pageToken && errorStatus(e) === 400 && !isQuotaError(e)) {
            // An expired pagination token can be replayed from page one. Stored message IDs
            // make replay idempotent; the original history baseline is retained.
            state.pageToken = null;
            state.lastPage = false;
            state.pending = [];
            state.failures = 0;
            await d.save(state);
            return result('pending', 'Pagination restarted safely.');
          }
          throw e;
        }
        pages++;
        state.pending = Array.from(new Set(page.ids.filter(Boolean)));
        state.pageToken = page.nextPageToken || null;
        state.lastPage = !state.pageToken;
        if (state.mode === 'history' && state.lastPage) {
          state.targetHistoryId = page.historyId || state.baseHistoryId;
        }
        // Persist the entire page before importing its first item.
        await d.save(state);
        if (!state.pending.length) continue;
      }
      if (!enoughTime()) break;
      const id = state.pending[0];
      attempted++;
      if (await d.importOne(id)) imported++;
      // Remove the ID only after the import or an intentional skip succeeds.
      state.pending = state.pending.slice(1);
      state.failures = 0;
      await d.save(state);
    }
    if (!state.pending.length && state.lastPage) {
      if (!state.targetHistoryId) throw new Error('Cannot complete mail sync without a history cursor.');
      // Store the mailbox history checkpoint only AFTER all pages and items finish.
      await d.complete(state.targetHistoryId);
      // Keep the cooldown across completed history runs too.
      const cooldown = freshState({ history_id: state.targetHistoryId });
      cooldown.notBefore = Math.max(state.notBefore, d.now() + MIN_RETRY_MS);
      await d.save(cooldown);
      return { imported, processed: attempted, status: 'complete' };
    }
    state.failures = 0;
    await d.save(state);
    return result('pending');
  } catch (e: any) {
    state.failures++;
    state.notBefore = Math.max(state.notBefore, d.now() + retryDelay(state.failures));
    await d.save(state);
    if (isQuotaError(e)) return result('backoff', 'Gmail rate limit reached; import will resume automatically.');
    if (isTransient(e)) return result('backoff', 'Temporary Gmail/network error; import will resume automatically.');
    return result('error', String(e?.message || e).slice(0, 400));
  }
}
