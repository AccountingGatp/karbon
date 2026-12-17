// Real header/body helpers; gmailFor returns the fake Gmail set by the test.
export * from '../../lib/gmail.ts?real';
export async function gmailFor(mailboxId) {
  const g = globalThis.__gmail?.(mailboxId);
  if (!g) throw new Error('Mailbox is not connected');
  return g;
}
