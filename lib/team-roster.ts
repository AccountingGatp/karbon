// Pending team registrations only affect the Settings roster. Actual access
// and assignment roles continue to be created by verified Google sign-in.
export type PendingTeamMember = { email: string; full_name: string; created_at?: string };
export type ActiveTeamMember = { id: string; email: string; full_name: string | null; role: string };
export const normalizedEmail = (email: string | null | undefined) => (email || '').trim().toLowerCase();
export function pendingTeamRows(active: ActiveTeamMember[], registered: PendingTeamMember[]) {
  const activeEmails = new Set(active.map(p => normalizedEmail(p.email)));
  return registered.filter(p => !activeEmails.has(normalizedEmail(p.email)))
    .sort((a,b) => a.full_name.localeCompare(b.full_name) || a.email.localeCompare(b.email));
}
export function newTeamRegistration(name: string, rawEmail: string, companyEmail: string) {
  const full_name = name.trim(), email = normalizedEmail(rawEmail);
  if (!full_name || full_name.length > 200) throw new Error('Enter the team member’s full name.');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Enter a valid company email address.');
  if (email.split('@')[1] !== normalizedEmail(companyEmail).split('@')[1]) throw new Error('Use an email address on your company domain.');
  return { full_name, email };
}
