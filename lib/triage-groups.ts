// Explicit member identity is independent of the member's parent organization.
export type TriageGroupMember = {
  id: string; group_id: string; record_type: 'contact' | 'client';
  client_id: string | null; contact_id: string | null; name: string;
  email: string | null; kind: 'Person' | 'Organization'; inbox_count: number;
};
export type TriageGroup = { id: string; name: string; members: TriageGroupMember[]; inbox_count: number };
export const normalizeAddress = (email: string | null | undefined) => (email || '').trim().toLowerCase();
export function groupSelection(groups: TriageGroup[], groupId?: string | null, memberId?: string | null) {
  const group = groups.find(g => g.id === groupId);
  const members = group?.members || [];
  const member = memberId ? members.find(m => m.id === memberId) : undefined;
  const selected = memberId ? (member ? [member] : []) : members;
  return {
    group, member, selected,
    clientIds: [...new Set(selected.flatMap(m => m.client_id ? [m.client_id] : []))],
    emails: [...new Set(selected.map(m => normalizeAddress(m.email)).filter(Boolean))]
  };
}
export function groupMatchesSearch(group: TriageGroup, search: string) {
  const q = search.trim().toLowerCase();
  if (!q || group.name.toLowerCase().includes(q)) return group.members;
  return group.members.filter(m => m.name.toLowerCase().includes(q) || normalizeAddress(m.email).includes(q));
}
