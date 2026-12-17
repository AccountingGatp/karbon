import test from 'node:test';
import assert from 'node:assert/strict';
import { mailboxAllowed } from '../lib/domains.ts';
test('mailbox domains: firm domain plus extra domains, case-insensitive', () => {
  const d = ['gatpsolutions.com', 'eldersberg.com'];
  assert.equal(mailboxAllowed('Accounts@GatpSolutions.com', d), true);
  assert.equal(mailboxAllowed('ap@eldersberg.com', d), true);
  assert.equal(mailboxAllowed('x@gmail.com', d), false);
  assert.equal(mailboxAllowed('x@evil-gatpsolutions.com', d), false);
  assert.equal(mailboxAllowed('anyone@x.com', []), true);
});
