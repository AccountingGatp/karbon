// Pure helpers for the sidebar, so its behaviour can be tested without a browser.
type Box = { id: string; email?: string | null; label?: string | null; display_name?: string | null };

// A short name for each mailbox: its label, then its display name, then the part of the
// address before the @. Two mailboxes that would look the same show the full address.
export function mailboxNames(boxes: Box[]): Record<string, string> {
  const short = (m: Box) => {
    const email = (m.email || '').trim();
    if (m.label?.trim()) return m.label.trim();
    if (m.display_name?.trim() && m.display_name.trim().toLowerCase() !== email.toLowerCase()) return m.display_name.trim();
    const local = email.split('@')[0];
    return local ? local[0].toUpperCase() + local.slice(1) : 'Mailbox';
  };
  const seen = new Map<string, number>();
  boxes.forEach(m => { const k = short(m).toLowerCase(); seen.set(k, (seen.get(k) || 0) + 1); });
  return Object.fromEntries(boxes.map(m => [m.id, seen.get(short(m).toLowerCase())! > 1 ? m.email || short(m) : short(m)]));
}

// Which mailbox row shows its folders: the chosen mailbox, "all", or none while a group is open.
export function openMailbox(o: { mb?: string | null; grp?: string | null }): string | null {
  return o.grp ? null : o.mb || 'all';
}

// A section follows the page (open on its own page, closed elsewhere) until its arrow is used.
export const sectionOpen = (onPage: boolean, chosen: boolean | null) => chosen ?? onPage;

export const countText = (n: any) => (n === undefined || n === null || n === '' ? '' : Number(n).toLocaleString('en-IN'));

// Order for the Groups list: pinned first, then groups with mail, both A to Z.
// Groups with nothing in Triage are returned separately so they can be tucked away.
// `keep` (the open or viewed group) always stays in the main list.
export function arrangeGroups<T extends { id: string; name: string; inbox_count: number }>(groups: T[], pinned: string[], keep: (string | null | undefined)[] = []) {
  const az = [...groups].sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true, sensitivity: 'base' }));
  const isPinned = (g: T) => pinned.includes(g.id);
  const quiet = (g: T) => !isPinned(g) && !g.inbox_count && !keep.includes(g.id);
  return { main: [...az.filter(isPinned), ...az.filter(g => !isPinned(g) && !quiet(g))], quiet: az.filter(quiet) };
}
