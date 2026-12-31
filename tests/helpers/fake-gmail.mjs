// Real header/body helpers; gmailFor returns the fake Gmail set by the test.
export * from '../../lib/gmail.ts?real';
export async function gmailFor(mailboxId, credential) {
  const g = globalThis.__gmail?.(mailboxId, credential);
  if (!g) throw new Error('Mailbox is not connected');
  return g;
}
