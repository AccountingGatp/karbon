import test from 'node:test';
import assert from 'node:assert/strict';
import { mailboxNames, openMailbox, sectionOpen, countText, arrangeGroups } from '../lib/sidebar.ts';

test('sidebar: short mailbox names, full address when two would look the same', () => {
  assert.deepEqual(mailboxNames([
    { id: '1', email: 'accounting@a.com', display_name: 'accounting@a.com' },
    { id: '2', email: 'ap@a.com', label: 'Payables' },
    { id: '3', email: 'info@a.com' }, { id: '4', email: 'info@b.com' }
  ]), { 1: 'Accounting', 2: 'Payables', 3: 'info@a.com', 4: 'info@b.com' });
});
test('sidebar: one place is open at a time', () => {
  assert.equal(openMailbox({}), 'all');
  assert.equal(openMailbox({ mb: 'm1' }), 'm1');
  assert.equal(openMailbox({ grp: 'g1' }), null);
});
test('sidebar: a section follows the page until its arrow is used', () => {
  assert.equal(sectionOpen(true, null), true);
  assert.equal(sectionOpen(false, null), false);
  assert.equal(sectionOpen(true, false), false);
  assert.equal(sectionOpen(false, true), true);
});
test('sidebar: counts', () => {
  assert.equal(countText(23178), '23,178');
  assert.equal(countText(0), '0');
  assert.equal(countText(undefined), '');
});
test('sidebar: groups are pinned first, then with mail A to Z; empty ones are tucked away', () => {
  const g = (id, name, inbox_count) => ({ id, name, inbox_count });
  const all = [g('a', 'Zen 10', 5), g('b', 'Zen 2', 1), g('c', 'Alpha', 0), g('d', 'Mango', 0), g('e', 'beta', 9)];
  const ids = r => [r.main.map(x => x.id), r.quiet.map(x => x.id)];
  assert.deepEqual(ids(arrangeGroups(all, [])), [['e', 'b', 'a'], ['c', 'd']]);
  assert.deepEqual(ids(arrangeGroups(all, ['d'])), [['d', 'e', 'b', 'a'], ['c']]);
  assert.deepEqual(ids(arrangeGroups(all, [], ['c'])), [['c', 'e', 'b', 'a'], ['d']], 'the group being viewed never disappears');
  assert.equal(all[0].id, 'a', 'the original list is not changed');
});
