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
