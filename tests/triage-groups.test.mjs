import test from 'node:test';
import assert from 'node:assert/strict';
import { groupSelection, groupMatchesSearch } from '../lib/triage-groups.ts';
import { buildScope, inScope, mergeRows, scopeKey } from '../lib/thread-list.ts';
const person = (id, name, email) => ({id,group_id:'g',record_type:'contact',client_id:null,contact_id:id,name,email,kind:'Person',inbox_count:0});
const org={id:'o',group_id:'g',record_type:'client',client_id:'org',contact_id:null,name:'Organization',email:'office@example.test',kind:'Organization',inbox_count:0};
const groups=[{id:'g',name:'Team',inbox_count:1,members:[person('p1','Pat',' PAT@example.test '),person('p2','Alex','alex@example.test'),person('p3','No address',null),org]}];
const mailboxes=[{id:'shared'},{id:'own',client_id:'org'},{id:'disabled',sync_enabled:false}];
const thread=(id,extras={})=>({id,mailbox_id:'shared',folder:'inbox',last_message_at:'2026-12-17T10:00:00Z',...extras});
const scope=(memberId=null)=>{const s=groupSelection(groups,'g',memberId);return buildScope(mailboxes,'inbox',null,null,s.clientIds,s.emails,{groupId:'g',memberId});};

test('unlinked people are retained and selected independently of organizations',()=>{
  const r=groupSelection(groups,'g');
  assert.equal(r.selected.length,4);
  assert.deepEqual(r.clientIds,['org']);
  assert.deepEqual(r.emails,['pat@example.test','alex@example.test','office@example.test']);
  assert.deepEqual(groupSelection(groups,'g','p1').clientIds,[]);
});
test('a participant match is exact and case-insensitive across any enabled mailbox',()=>{
  const s=scope('p1');
  assert.ok(inScope(thread('a',{participant_emails:['PAT@EXAMPLE.TEST']}),s));
  assert.ok(!inScope(thread('b',{participant_emails:['pat@example.test.evil']}),s));
  assert.ok(!inScope(thread('c',{mailbox_id:'disabled',participant_emails:['pat@example.test']}),s));
  assert.ok(!inScope(thread('d',{client_id:'org',participant_emails:['other@example.test']}),s));
});
test('a group combines actual people and explicitly added organizations',()=>{
  const s=scope();
  assert.ok(inScope(thread('p',{participant_emails:['alex@example.test']}),s));
  assert.ok(inScope(thread('c',{client_id:'org'}),s));
  assert.ok(inScope(thread('o',{mailbox_id:'own'}),s));
  assert.ok(!inScope(thread('z',{participant_emails:['someone@example.test']}),s));
});
test('missing email or removed membership does not expose every conversation',()=>{
  assert.equal(inScope(thread('a'),scope('p3')),false);
  assert.equal(inScope(thread('a',{participant_emails:['pat@example.test']}),scope('missing')),false);
});
test('group and member search includes names and email addresses',()=>{
  assert.equal(groupMatchesSearch(groups[0],'team').length,4);
  assert.deepEqual(groupMatchesSearch(groups[0],'PAT@EX').map(m=>m.id),['p1']);
  assert.deepEqual(groupMatchesSearch(groups[0],'alex').map(m=>m.id),['p2']);
  assert.equal(groupMatchesSearch(groups[0],'not present').length,0);
});
test('scope keys distinguish group, member and changed email even when clients are identical',()=>{
  assert.notEqual(scopeKey(scope()),scopeKey(scope('p1')));
  assert.notEqual(scopeKey(scope('p1')),scopeKey(scope('p2')));
  const other={...scope('p1'),groupId:'other'};
  assert.notEqual(scopeKey(scope('p1')),scopeKey(other));
  assert.notEqual(scopeKey(scope('p1')),scopeKey({...scope('p1'),participantEmails:new Set(['updated@example.test'])}));
});
test('realtime merges add matching participants once and remove changed participants',()=>{
  const s=scope('p1');
  const a=thread('a',{participant_emails:['pat@example.test']});
  assert.equal(mergeRows([], [a,a], s).length,1);
  assert.deepEqual(mergeRows([a],[{...a,participant_emails:['different@example.test']}],s),[]);
});
