import test from 'node:test';
import assert from 'node:assert/strict';
import { newTeamRegistration, pendingTeamRows } from '../lib/team-roster.ts';
test('registers a normalized company email without creating an authentication account',()=>{
  assert.deepEqual(newTeamRegistration(' Example Person ',' EXAMPLE@company.test ','admin@company.test'),{full_name:'Example Person',email:'example@company.test'});
});
test('rejects blank names, invalid email and other domains',()=>{
  assert.throws(()=>newTeamRegistration(' ','person@company.test','admin@company.test'));
  assert.throws(()=>newTeamRegistration('Person','person','admin@company.test'));
  assert.throws(()=>newTeamRegistration('Person','person@other.test','admin@company.test'));
});
test('pending members disappear from pending rows once their verified profile exists',()=>{
  const registered=[{full_name:'Example Person',email:'example@company.test'},{full_name:'Other Person',email:'other@company.test'}];
  assert.equal(pendingTeamRows([],registered).length,2);
  assert.deepEqual(pendingTeamRows([{id:'x',email:'EXAMPLE@company.test',full_name:'Example Person',role:'associate'}],registered).map(p=>p.email),['other@company.test']);
});
