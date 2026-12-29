// A client project is a board grouping, not a replacement for existing work items.
export type WorkRow = {
  id: string; client_id?: string | null; title: string; status: string;
  assignee?: string | null; due_date?: string | null;
  clients?: { name?: string; project_status?: string | null } | null;
};
export type Project<T extends WorkRow> = { key: string; clientId: string; title: string; status: string; items: T[] };
export function projectStatus(items: WorkRow[]): string {
  const saved = items[0]?.clients?.project_status;
  if (saved) return saved;
  // Keep active work visible; mixed statuses never imply completion.
  for (const status of ['waiting', 'progress', 'review', 'planned', 'done']) {
    if (items.some(item => item.status === status)) return status;
  }
  return 'planned';
}
export function groupProjects<T extends WorkRow>(items: T[]): Project<T>[] {
  const grouped = new Map<string, T[]>();
  for (const item of items) {
    if (!item.client_id) continue;
    const group = grouped.get(item.client_id) || [];
    group.push(item);
    grouped.set(item.client_id, group);
  }
  return Array.from(grouped, ([clientId, rows]) => ({
    key: 'project:' + clientId, clientId, title: rows[0].clients?.name || 'Client project',
    status: projectStatus(rows), items: rows
  }));
}
export function safeSopUrl(value: string): string | null {
  try {
    const url = new URL(value.trim());
    return ['https:', 'http:'].includes(url.protocol) ? url.href : null;
  } catch { return null; }
}
