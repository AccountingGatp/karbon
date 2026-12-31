import test from 'node:test';
import assert from 'node:assert/strict';
import { inScope, compareThreads, mergeRows, nextSelection, scopeMailboxIds, buildScope, scopeKey } from '../lib/thread-list.ts';

const S = (folder = 'inbox', ids = ['m1', 'm2']) => ({ folder, mailboxIds: new Set(ids) });
const T = (id, at, extra = {}) => ({ id, mailbox_id: 'm1', folder: 'inbox', last_message_at: at, ...extra });

test('scope respects folder, sent, drafts and mailbox', () => {
  assert.equal(inScope(T('a', '1'), S()), true);
  assert.equal(inScope(T('a', '1', { mailbox_id: 'm9' }), S()), false);
  assert.equal(inScope(T('a', '1', { folder: 'cleared' }), S()), false);
  assert.equal(inScope(T('a', '1', { folder: 'cleared', has_outbound: true }), S('sent')), true);
  assert.equal(inScope(T('a', '1', { draft: 'hi' }), S('drafts')), true);
  assert.equal(inScope(T('a', '1', { draft: '' }), S('drafts')), false);
});

test('merge updates in place, keeps joined client name, sorts newest first', () => {
  const rows = [T('a', '2026-12-17T10:00', { clients: { name: 'Acme' } }), T('b', '2026-12-17T09:00')];
  const out = mergeRows(rows, [{ ...T('a', '2026-12-17T10:00'), unread: false }], S());
  assert.equal(out[0].clients.name, 'Acme');
  assert.equal(out[0].unread, false);
  const withNew = mergeRows(out, [T('c', '2026-12-17T11:00')], S());
  assert.deepEqual(withNew.map(r => r.id), ['c', 'a', 'b']);
});

test('merge removes rows that leave the folder or are deleted', () => {
  const rows = [T('a', '2'), T('b', '1')];
  assert.deepEqual(mergeRows(rows, [{ ...T('a', '2'), folder: 'cleared' }], S()).map(r => r.id), ['b']);
  assert.deepEqual(mergeRows(rows, [], S(), ['b']).map(r => r.id), ['a']);
});

test('unchanged list is returned as the same array (no re-render)', () => {
  const rows = [T('a', '1')];
  assert.equal(mergeRows(rows, [], S()), rows);
});

test('next selection moves down, then up at the end', () => {
  const list = [T('a', '3'), T('b', '2'), T('c', '1')];
  assert.equal(nextSelection(list, 'a', ['a']), 'b');
  assert.equal(nextSelection(list, 'c', ['c']), 'b');
  assert.equal(nextSelection(list, 'b', ['a', 'b', 'c']), null);
  assert.equal(nextSelection(list, 'a', ['b']), 'a');
});

test('mailbox scope: disabled mailboxes hidden, single mailbox view', () => {
  const mbs = [{ id: 'm1', client_id: 'g1' }, { id: 'm2', client_id: 'g1', sync_enabled: false }, { id: 'm3', client_id: null }];
  assert.deepEqual([...scopeMailboxIds(mbs)], ['m1', 'm3']);
  assert.deepEqual([...scopeMailboxIds(mbs, null, 'm3')], ['m3']);
  assert.deepEqual([...scopeMailboxIds(mbs, null, 'm2')], []);
});

test('client view includes mail sorted to the client from the shared mailbox and its own mailboxes', () => {
  const mbs = [{ id: 'own', client_id: 'eld' }, { id: 'acct', client_id: null }];
  const s = buildScope(mbs, 'inbox', 'eld');
  assert.equal(inScope(T('x', '1', { mailbox_id: 'acct', client_id: 'eld' }), s), true);  // sorted from accounting@
  assert.equal(inScope(T('y', '1', { mailbox_id: 'own', client_id: null }), s), true);    // arrived in its own ID
  assert.equal(inScope(T('z', '1', { mailbox_id: 'acct', client_id: 'other' }), s), false);
  assert.equal(inScope(T('w', '1', { mailbox_id: 'acct', client_id: null }), s), false);
});

test('unsorted view shows only unsorted mail from mailboxes not linked to a client', () => {
  const mbs = [{ id: 'own', client_id: 'eld' }, { id: 'acct', client_id: null }];
  const s = buildScope(mbs, 'inbox', 'none');
  assert.equal(inScope(T('a', '1', { mailbox_id: 'acct', client_id: null }), s), true);
  assert.equal(inScope(T('b', '1', { mailbox_id: 'acct', client_id: 'eld' }), s), false); // sorting it removes it
  assert.equal(inScope(T('c', '1', { mailbox_id: 'own', client_id: null }), s), false);
  assert.notEqual(scopeKey(s), scopeKey(buildScope(mbs, 'inbox', 'eld')));
});

test('sorting puts undated threads last and is stable', () => {
  const list = [T('b', null), T('a', '1'), T('c', '1')].sort(compareThreads);
  assert.deepEqual(list.map(r => r.id), ['a', 'c', 'b']);
});

test('client group view: mail of every client in the group, from any mailbox', () => {
  const mbs = [{ id: 'own', client_id: 'b' }, { id: 'acct', client_id: null }];
  const s = buildScope(mbs, 'inbox', null, null, ['a', 'b']);
  assert.equal(inScope(T('1', '1', { mailbox_id: 'acct', client_id: 'a' }), s), true);
  assert.equal(inScope(T('2', '1', { mailbox_id: 'own', client_id: null }), s), true);  // b's own mailbox
  assert.equal(inScope(T('3', '1', { mailbox_id: 'acct', client_id: 'c' }), s), false);
  const empty = buildScope(mbs, 'inbox', null, null, []);
  assert.equal(inScope(T('4', '1', { mailbox_id: 'acct', client_id: 'a' }), empty), false);
  assert.notEqual(scopeKey(s), scopeKey(empty));
});

test('assigned-to scope: me, a person, unassigned, and realtime moves', async () => {
  const { assigneeFilter, withAssignee } = await import('../lib/thread-list.ts');
  assert.equal(assigneeFilter(null, 'u1'), undefined);
  assert.equal(assigneeFilter('me', 'u1'), 'u1');
  assert.equal(assigneeFilter('none', 'u1'), null);
  assert.equal(assigneeFilter('u2', 'u1'), 'u2');
  const mine = withAssignee(S(), 'u1');
  assert.equal(inScope(T('a', '1', { assignee: 'u1' }), mine), true);
  assert.equal(inScope(T('a', '1', { assignee: 'u2' }), mine), false);
  assert.equal(inScope(T('a', '1'), mine), false);
  assert.equal(inScope(T('a', '1'), withAssignee(S(), null)), true);
  assert.equal(inScope(T('a', '1', { assignee: 'u1' }), withAssignee(S(), null)), false);
  assert.equal(inScope(T('a', '1', { assignee: 'u9' }), S()), true);
  // Reassigning to someone else removes it from my list; assigning to me adds it.
  const a = T('a', '1', { assignee: 'u1' });
  assert.deepEqual(mergeRows([a], [{ ...a, assignee: 'u2' }], mine), []);
  assert.equal(mergeRows([], [a], mine).length, 1);
  assert.notEqual(scopeKey(mine), scopeKey(S()));
  assert.notEqual(scopeKey(mine), scopeKey(withAssignee(S(), null)));
});

test('new inbox arrivals are held without delaying existing thread edits or other folders', async () => {
  const { shouldHoldNewThread } = await import('../lib/thread-list.ts');
  const row = T('new', '3');
  const visible = new Set(['old']);
  const staged = new Map();
  assert.equal(shouldHoldNewThread(row, S(), visible, new Set(['new']), staged), true);
  staged.set('new', 1);
  assert.equal(shouldHoldNewThread(row, S(), visible, new Set(), staged), true);
  assert.equal(shouldHoldNewThread({...row, folder: 'cleared'}, S(), visible, new Set(), staged), false);
  assert.equal(shouldHoldNewThread({...row, mailbox_id: 'outside'}, S(), visible, new Set(['new']), staged), false);
  assert.equal(shouldHoldNewThread(T('old', '4'), S(), visible, new Set(['old']), staged), false);
  assert.equal(shouldHoldNewThread(row, S(), visible, new Set(), new Map()), false);
  assert.equal(shouldHoldNewThread({...row, has_outbound: true}, S('sent'), visible, new Set(['new']), staged), false);
});
