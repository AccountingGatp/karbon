// Pure helpers for the Triage list. They keep the visible list stable while
// realtime changes arrive, so rows update in place instead of reloading.

export type ThreadRow = {
  id: string; mailbox_id: string; folder: string; has_outbound?: boolean; draft?: string | null;
  last_message_at?: string | null; [key: string]: any;
};

// clientId: one client's mail (sorted to it, or in one of its own mailboxes).
// unsorted: mail not sorted to any client (mailboxIds then holds only unlinked mailboxes).
export type Scope = { folder: string; mailboxIds: Set<string>; clientId?: string | null; clientBoxIds?: Set<string>; unsorted?: boolean };

// Does a thread belong in the list the user is looking at?
export function inScope(t: ThreadRow, s: Scope): boolean {
  if (!t || !s.mailboxIds.has(t.mailbox_id)) return false;
  if (s.unsorted && t.client_id) return false;
  if (s.clientId && t.client_id !== s.clientId && !s.clientBoxIds?.has(t.mailbox_id)) return false;
  if (s.folder === 'sent') return !!t.has_outbound;
  if (s.folder === 'drafts') return !!(t.draft && t.draft.length);
  return t.folder === s.folder;
}

// Newest first; threads without a date last; id as a stable tie-breaker.
export function compareThreads(a: ThreadRow, b: ThreadRow): number {
  const x = a.last_message_at || '', y = b.last_message_at || '';
  if (x !== y) return x < y ? 1 : -1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

// Merge fresh rows (from realtime or a refetch) into the list.
// Rows that left the scope are removed; joined fields are kept when a fresh row lacks them.
export function mergeRows(rows: ThreadRow[], fresh: ThreadRow[], s: Scope, removedIds: string[] = []): ThreadRow[] {
  if (!fresh.length && !removedIds.length) return rows;
  const byId = new Map(rows.map(r => [r.id, r]));
  for (const id of removedIds) byId.delete(id);
  for (const f of fresh) {
    const old = byId.get(f.id);
    const merged = old ? { ...old, ...f, clients: f.clients ?? old.clients, work_items: f.work_items ?? old.work_items } : f;
    if (inScope(merged, s)) byId.set(f.id, merged); else byId.delete(f.id);
  }
  return Array.from(byId.values()).sort(compareThreads);
}

// After removing ids, pick the next row below the current one (or above, at the end).
export function nextSelection(list: ThreadRow[], sel: string | null, ids: string[]): string | null {
  if (!sel || !ids.includes(sel)) return sel;
  const i = list.findIndex(t => t.id === sel);
  if (i < 0) return null;
  const after = list.slice(i + 1).find(t => !ids.includes(t.id));
  if (after) return after.id;
  return list.slice(0, i).reverse().find(t => !ids.includes(t.id))?.id || null;
}

type Box = { id: string; client_id?: string | null; sync_enabled?: boolean | null };

// Build the view from the URL: a single mailbox (mb), one client (cl=<id>), unsorted mail (cl=none) or everything.
export function buildScope(mailboxes: Box[], folder: string, cl?: string | null, mb?: string | null): Scope {
  const enabled = mailboxes.filter(m => m.sync_enabled !== false);
  if (mb) return { folder, mailboxIds: new Set(enabled.filter(m => m.id === mb).map(m => m.id)) };
  if (cl === 'none') return { folder, unsorted: true, mailboxIds: new Set(enabled.filter(m => !m.client_id).map(m => m.id)) };
  const all = new Set(enabled.map(m => m.id));
  if (cl) return { folder, mailboxIds: all, clientId: cl, clientBoxIds: new Set(enabled.filter(m => m.client_id === cl).map(m => m.id)) };
  return { folder, mailboxIds: all };
}

// Kept for callers that only need mailbox ids.
export function scopeMailboxIds(mailboxes: Box[], clientId?: string | null, mailboxId?: string | null): Set<string> {
  return buildScope(mailboxes, 'inbox', clientId, mailboxId).mailboxIds;
}

export const scopeKey = (s: Scope) =>
  [s.folder, Array.from(s.mailboxIds).sort().join(','), s.clientId || '', Array.from(s.clientBoxIds || []).sort().join(','), s.unsorted ? 'u' : ''].join('|');
