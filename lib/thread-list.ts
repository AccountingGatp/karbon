// Pure helpers for the Triage list. They keep the visible list stable while
// realtime changes arrive, so rows update in place instead of reloading.

export type ThreadRow = {
  id: string; mailbox_id: string; folder: string; has_outbound?: boolean; draft?: string | null;
  last_message_at?: string | null; [key: string]: any;
};

// clientIds: mail of one client or of a Contacts client group (sorted to one of
// them, or arriving in one of their own mailboxes = clientBoxIds).
// unsorted: mail not sorted to any client (mailboxIds then holds only unlinked mailboxes).
export type Scope = {
  folder: string; mailboxIds: Set<string>; clientIds?: Set<string>; clientBoxIds?: Set<string>; unsorted?: boolean;
  participantEmails?: Set<string>; groupId?: string; memberId?: string | null;
  /** Only conversations assigned to this person (null = unassigned). Undefined = anyone. */
  assignee?: string | null;
  /** @deprecated use clientIds */ clientId?: string | null;
};

// Does a thread belong in the list the user is looking at?
export function inScope(t: ThreadRow, s: Scope): boolean {
  if (!t || !s.mailboxIds.has(t.mailbox_id)) return false;
  if (s.unsorted && t.client_id) return false;
  if (s.assignee !== undefined && (t.assignee || null) !== s.assignee) return false;
  if (s.clientIds || s.participantEmails) {
    const clientMatch = Boolean(t.client_id && s.clientIds?.has(t.client_id)) || Boolean(s.clientBoxIds?.has(t.mailbox_id));
    const personMatch = (t.participant_emails || []).some((email: string) => s.participantEmails?.has(email.trim().toLowerCase()));
    if (!clientMatch && !personMatch) return false;
  }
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

// Build the view from the URL: a single mailbox (mb), one client (cl=<id>), a
// Contacts client group (groupClientIds), unsorted mail (cl=none) or everything.
export function buildScope(mailboxes: Box[], folder: string, cl?: string | null, mb?: string | null, groupClientIds?: string[] | null, groupEmails?: string[] | null, groupRoute?: {groupId: string; memberId?: string | null}): Scope {
  const enabled = mailboxes.filter(m => m.sync_enabled !== false);
  if (mb) return { folder, mailboxIds: new Set(enabled.filter(m => m.id === mb).map(m => m.id)) };
  if (cl === 'none') return { folder, unsorted: true, mailboxIds: new Set(enabled.filter(m => !m.client_id).map(m => m.id)) };
  const all = new Set(enabled.map(m => m.id));
  const ids = groupClientIds ? groupClientIds : cl ? [cl] : null;
  if (ids || groupEmails || groupRoute) {
    const set = new Set(ids || []);
    return { folder, mailboxIds: all, clientIds: set, clientId: ids?.length === 1 ? ids[0] : null,
      clientBoxIds: new Set(enabled.filter(m => m.client_id && set.has(m.client_id)).map(m => m.id)),
      ...(groupEmails ? { participantEmails: new Set(groupEmails.map(e => e.trim().toLowerCase()).filter(Boolean)) } : {}),
      ...(groupRoute || {}) };
  }
  return { folder, mailboxIds: all };
}

// ?as=me | <person id> | none  →  the assignee filter for a scope.
export function assigneeFilter(as: string | null | undefined, meId?: string | null): string | null | undefined {
  if (!as) return undefined;
  if (as === 'none') return null;
  if (as === 'me') return meId || '00000000-0000-0000-0000-000000000000';
  return as;
}
export const withAssignee = (s: Scope, a: string | null | undefined): Scope => (a === undefined ? s : { ...s, assignee: a });

// Kept for callers that only need mailbox ids.
export function scopeMailboxIds(mailboxes: Box[], clientId?: string | null, mailboxId?: string | null): Set<string> {
  return buildScope(mailboxes, 'inbox', clientId, mailboxId).mailboxIds;
}

export const scopeKey = (s: Scope) =>
  [s.folder, Array.from(s.mailboxIds).sort().join(','), s.clientIds ? 'c:' + Array.from(s.clientIds).sort().join(',') : '', Array.from(s.clientBoxIds || []).sort().join(','), s.unsorted ? 'u' : '', s.groupId || '', s.memberId || '', s.assignee === undefined ? '' : 'a:' + (s.assignee ?? 'none'), JSON.stringify(Array.from(s.participantEmails || []).sort())].join('|');

// Hold newly arrived inbox conversations for the refresh banner. Existing rows
// and non-inbox views retain live edits; a staged row leaving scope is discarded.
export function shouldHoldNewThread(row: ThreadRow, scope: Scope, visible: Set<string>, inserted: Set<string>, staged: Map<string, number>): boolean {
  return scope.folder === 'inbox' && inScope(row, scope) && !visible.has(row.id)
    && (inserted.has(row.id) || staged.has(row.id));
}
