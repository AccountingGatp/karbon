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
import { cleanClientDomain, domainOf } from '../lib/domains.ts';
test('client domain rules: cleaned, free providers refused', () => {
  assert.equal(cleanClientDomain('  @Eldersberg.com '), 'eldersberg.com');
  assert.equal(cleanClientDomain('https://www.eldersberg.com/contact'), 'eldersberg.com');
  assert.equal(cleanClientDomain('priya@eldersberg.co.in'), 'eldersberg.co.in');
  assert.equal(cleanClientDomain('gmail.com'), null);
  assert.equal(cleanClientDomain('not a domain'), null);
  assert.equal(domainOf('A@B.COM'), 'b.com');
});
