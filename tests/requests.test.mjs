import test from 'node:test';
import assert from 'node:assert/strict';
import { atLocal, localDate, addDays, nextReminder, fillPlaceholders, requestEmail, reminderEmail, nextMonthlyRun, parseEmails, sendLaterPresets, checkSendAt } from '../lib/requests.ts';

const ist = (s) => new Date(s + '+05:30');        // a time written in India time
const show = (d) => d && new Date(d.getTime() + 330 * 60000).toISOString().slice(0, 16).replace('T', ' ');

test('India time helpers', () => {
  assert.equal(atLocal('2026-12-18', '10:00').toISOString(), '2026-12-18T04:30:00.000Z');
  assert.equal(localDate(new Date('2026-12-18T19:00:00Z')), '2026-12-19');   // 00:30 IST next day
  assert.equal(addDays('2026-12-30', 3), '2027-01-02');
  assert.equal(addDays('2027-03-01', -1), '2027-02-28');
});

test('gentle: 7 days before, on the due date, then daily while overdue', () => {
  const sent = ist('2026-12-01T11:00');
  const p = { mode: 'gentle', due: '2026-12-20', sent: 0, max: 5, lastSentAt: sent };
  assert.equal(show(nextReminder(p, sent)), '2026-12-13 10:00');
  assert.equal(show(nextReminder({ ...p, sent: 1, lastSentAt: ist('2026-12-13T10:00') }, ist('2026-12-13T10:01'))), '2026-12-20 10:00');
  assert.equal(show(nextReminder({ ...p, sent: 2, lastSentAt: ist('2026-12-20T10:00') }, ist('2026-12-20T10:01'))), '2026-12-21 10:00');
  // request sent 3 days before the due date: the "7 days before" slot has passed
  assert.equal(show(nextReminder({ ...p, lastSentAt: ist('2026-12-17T15:00') }, ist('2026-12-17T15:00'))), '2026-12-20 10:00');
  // sent the evening before the due date: never within 20 hours, so the next morning is skipped
  assert.equal(show(nextReminder({ ...p, lastSentAt: ist('2026-12-19T18:00') }, ist('2026-12-19T18:00'))), '2026-12-21 10:00');
});

test('gentle without a due date: every 3 days', () => {
  const p = { mode: 'gentle', due: null, sent: 0, max: 5, lastSentAt: ist('2026-12-18T12:00') };
  assert.equal(show(nextReminder(p, ist('2026-12-18T12:00'))), '2026-12-21 10:00');
});

test('urgent and custom', () => {
  const at = ist('2026-12-18T09:00');
  assert.equal(show(nextReminder({ mode: 'urgent', sent: 0, max: 5, lastSentAt: at }, at)), '2026-12-19 10:00');
  assert.equal(show(nextReminder({ mode: 'custom', every: 2, sent: 0, max: 5, lastSentAt: at }, at)), '2026-12-20 10:00');
  // the cron ran late: next slot is still in the future, never in the past
  assert.equal(show(nextReminder({ mode: 'urgent', sent: 1, max: 5, lastSentAt: at }, ist('2026-12-22T15:00'))), '2026-12-23 10:00');
  assert.equal(show(nextReminder({ mode: 'custom', every: 99, sent: 0, max: 5, lastSentAt: at }, at)), '2027-01-17 10:00'); // capped at 30 days
});

test('stops at the limit or when off', () => {
  const at = ist('2026-12-18T09:00');
  assert.equal(nextReminder({ mode: 'urgent', sent: 5, max: 5, lastSentAt: at }, at), null);
  assert.equal(nextReminder({ mode: 'off', sent: 0, max: 5, lastSentAt: at }, at), null);
});

test('placeholders', () => {
  const now = ist('2027-01-05T10:00');
  assert.equal(fillPlaceholders('GST for {last_month} – {client}, {Contact}. Due {due_date}. {month} {year} {unknown}', { client: 'Eldersberg Pvt Ltd', contact: 'Ravi Sharma', now, due: '2027-01-12' }),
    'GST for December 2026 – Eldersberg Pvt Ltd, Ravi. Due 12 Jan 2027. January 2027 2027 {unknown}');
  assert.equal(fillPlaceholders('Dear {contact}', { now }), 'Dear Sir/Madam');
});

test('request and reminder text', () => {
  const body = requestEmail('Dear Ravi,', ['Bank statement', ' ', 'Sales invoices'], '2026-12-25');
  assert.match(body, /Please send:\n1\. Bank statement\n2\. Sales invoices/);
  assert.match(body, /Due by: 25 Dec 2026/);
  const r = reminderEmail({ n: 2, max: 5, outstanding: ['Bank statement'], due: '2026-12-20', now: ist('2026-12-22T10:00') });
  assert.match(r, /• Bank statement/);
  assert.match(r, /due on 20 Dec 2026 \(2 days ago\)/);
  assert.match(reminderEmail({ n: 1, max: 5, outstanding: ['X'], due: '2026-12-22', now: ist('2026-12-22T10:00') }), /due today/);
  assert.match(reminderEmail({ n: 1, max: 5, outstanding: ['X'], note: 'Please hurry', now: ist('2026-12-22T10:00') }), /^Please hurry/);
});

test('monthly runs', () => {
  assert.equal(show(nextMonthlyRun(1, '10:00', ist('2026-12-18T12:00'))), '2027-01-01 10:00');
  assert.equal(show(nextMonthlyRun(18, '13:00', ist('2026-12-18T12:00'))), '2026-12-18 13:00');
  assert.equal(show(nextMonthlyRun(18, '10:00', ist('2026-12-18T12:00'))), '2027-01-18 10:00');
  assert.equal(show(nextMonthlyRun(31, '10:00', ist('2027-02-01T00:00'))), '2027-02-28 10:00'); // day capped at 28
});

test('addresses', () => {
  assert.deepEqual(parseEmails('Ravi <Ravi@Eldersberg.com>, a@b.co; a@b.co\nnot-an-email'), { ok: ['ravi@eldersberg.com', 'a@b.co'], bad: ['not-an-email'] });
  assert.deepEqual(parseEmails(''), { ok: [], bad: [] });
});

test('send-later presets and limits', () => {
  const now = ist('2026-12-18T11:00'); // Friday
  const p = sendLaterPresets(now).map(x => show(x.at));
  assert.deepEqual(p, ['2026-12-19 09:00', '2026-12-19 14:00', '2026-12-21 09:00']);
  assert.equal(show(sendLaterPresets(ist('2026-12-21T08:00'))[2].at), '2026-12-28 09:00'); // on a Monday: next Monday
  assert.equal(checkSendAt(new Date(now.getTime() + 30_000), now), 'Pick a time at least a minute from now.');
  assert.equal(checkSendAt(new Date(now.getTime() + 3_600_000), now), null);
  assert.match(checkSendAt(new Date('x'), now), /valid/);
});
