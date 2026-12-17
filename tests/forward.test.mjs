import test from 'node:test';
import assert from 'node:assert/strict';
import { forwardedFromClient, forwardedSender, looksForwarded, parseFromValue, replyTargets } from '../lib/forward.ts';

const FIRM = ['gatpsolutions.com'];
const gmailFwd = `Please handle this.

---------- Forwarded message ---------
From: Ravi Sharma <Ravi@Eldersberg.com>
Date: Wed, 17 Dec 2026 at 10:02
Subject: GST invoices
To: Nikhar <nikhar@gatpsolutions.com>

Attached are the invoices.`;

test('Gmail forward from a teammate finds the client', () => {
  assert.deepEqual(forwardedFromClient({ fromEmail: 'nikhar@gatpsolutions.com', subject: 'Fwd: GST invoices', text: gmailFwd, internal: FIRM }),
    { email: 'ravi@eldersberg.com', name: 'Ravi Sharma' });
});

test('Outlook forward with mailto and bold markers', () => {
  const t = 'FYI\n\n________________________________\n*From:* Accounts Team [mailto:accounts@nova.in]\nSent: Tuesday\nTo: Sir';
  assert.deepEqual(forwardedFromClient({ fromEmail: 'sir@gatpsolutions.com', subject: 'FW: Ledger', text: t, internal: FIRM }),
    { email: 'accounts@nova.in', name: 'Accounts Team' });
});

test('a chain forwarded by two teammates skips internal senders', () => {
  const t = '---------- Forwarded message ---------\nFrom: Sir <sir@gatpsolutions.com>\n\n---------- Forwarded message ---------\nFrom: "Meera K" <meera@kapoor.co.in>\n';
  assert.equal(forwardedFromClient({ fromEmail: 'nikhar@gatpsolutions.com', subject: 'Fwd: Fwd: TDS', text: t, internal: FIRM }).email, 'meera@kapoor.co.in');
});

test('a client forwarding their vendor mail stays the client', () => {
  assert.equal(forwardedFromClient({ fromEmail: 'ravi@eldersberg.com', subject: 'Fwd: bill', text: 'From: Vendor <v@vendor.com>', internal: FIRM }), null);
});

test('an internal reply that quotes Outlook headers is not a forward', () => {
  assert.equal(looksForwarded('RE: Ledger', 'ok\nFrom: Ravi <ravi@eldersberg.com>'), false);
  assert.equal(forwardedFromClient({ fromEmail: 'nikhar@gatpsolutions.com', subject: 'RE: Ledger', text: 'ok\nFrom: Ravi <ravi@eldersberg.com>', internal: FIRM }), null);
});

test('body marker alone counts as a forward', () => {
  assert.equal(looksForwarded('GST invoices', gmailFwd), true);
  assert.equal(looksForwarded('Fw: x', ''), true);
  assert.equal(looksForwarded('Re: Fwd: x', ''), true);
});

test('From value variants', () => {
  assert.deepEqual(parseFromValue('ravi@eldersberg.com'), { email: 'ravi@eldersberg.com', name: 'ravi@eldersberg.com' });
  assert.deepEqual(parseFromValue('"Shah, Amit" <amit@x.co>'), { email: 'amit@x.co', name: 'Shah, Amit' });
  assert.equal(parseFromValue('Someone without address'), null);
  assert.equal(forwardedSender('From: Only Internal <a@gatpsolutions.com>', FIRM), null);
});

test('reply targets put the client first and the forwarder second', () => {
  const r = replyTargets({ from_email: 'nikhar@gatpsolutions.com', from_name: 'Nikhar', fwd_from_email: 'ravi@eldersberg.com', fwd_from_name: 'Ravi' });
  assert.deepEqual(r.map(x => x.email), ['ravi@eldersberg.com', 'nikhar@gatpsolutions.com']);
  assert.equal(r[1].via, true);
  assert.deepEqual(replyTargets({ from_email: 'a@b.com', from_name: 'A' }).map(x => x.email), ['a@b.com']);
});
