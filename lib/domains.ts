// Which email domains may be connected as mailboxes.
// ALLOWED_DOMAIN is the firm's own domain; ALLOWED_MAILBOX_DOMAINS adds others (comma separated).
export function mailboxDomains(): string[] {
  return [process.env.ALLOWED_DOMAIN || '', ...(process.env.ALLOWED_MAILBOX_DOMAINS || '').split(',')]
    .map(d => d.trim().toLowerCase().replace(/^@/, '')).filter(Boolean);
}
export function mailboxAllowed(email: string, domains = mailboxDomains()): boolean {
  if (!domains.length) return true;
  const d = (email.split('@')[1] || '').toLowerCase();
  return domains.includes(d);
}

// Free email providers: a sender's domain here never identifies a client.
export const PUBLIC_DOMAINS = new Set([
  'gmail.com', 'googlemail.com', 'yahoo.com', 'yahoo.co.in', 'ymail.com', 'rediffmail.com', 'outlook.com', 'hotmail.com',
  'live.com', 'msn.com', 'icloud.com', 'me.com', 'aol.com', 'protonmail.com', 'proton.me', 'zoho.com', 'zohomail.in', 'gmx.com', 'mail.com'
]);
export const domainOf = (email?: string | null) => (email || '').trim().toLowerCase().split('@')[1] || '';
// A domain that can be used as a sorting rule for a client.
export function cleanClientDomain(input: string): string | null {
  const d = input.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/^.*@/, '').replace(/\/.*$/, '');
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(d) || PUBLIC_DOMAINS.has(d)) return null;
  return d;
}
