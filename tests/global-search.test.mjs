import test from 'node:test';
import assert from 'node:assert/strict';
import { searchPattern, resultHref, mergeResults, fetchGlobalResults } from '../lib/global-search.ts';
test('literal search punctuation is escaped',()=>{
 assert.equal(searchPattern('  10%_\\  '),'%10\\%\\_\\\\%');
});
test('client, work and email links open exact records',()=>{
 assert.equal(resultHref('client','c1'),'/work?client=c1');
 assert.equal(resultHref('work','w1',{clientId:'c1'}),'/work?client=c1&open=w1');
 assert.equal(resultHref('email','e1',{folder:'later'}),'/triage?f=later&id=e1');
 assert.equal(resultHref('person','p1'),'/contacts?p=p1');
 assert.equal(resultHref('group','g1'),'/contacts?t=groups&g=g1');
});
test('duplicate matches are merged',()=>assert.deepEqual(mergeResults([{id:'1'}],[{id:'1'},{id:'2'}]),[{id:'1'},{id:'2'}]));
function fake(tables){
 const reads=[];
 return {reads,from(table){let rows=tables[table]||[],lim=50; const chain={
  select(){return chain},ilike(k,pattern){const val=pattern.slice(1,-1).toLowerCase(); rows=rows.filter(r=>String(r[k]||'').toLowerCase().includes(val));return chain},
  in(k,ids){rows=rows.filter(r=>ids.includes(r[k]));return chain},order(){return chain},limit(n){lim=n;return chain},
  then(resolve){reads.push(table);return Promise.resolve({data:rows.slice(0,lim),error:null}).then(resolve)}
 };return chain;}}
}
test('client search prioritizes the organization, matches linked work and excludes switched-off mailbox mail',async()=>{
 const db=fake({clients:[{id:'c1',name:'Eldersburg Arthritis LLC'}],contacts:[{id:'p1',name:'Test',email:'elder@example.com'}],client_groups:[{id:'g1',name:'Eldersburg'}],work_items:[{id:'w1',title:'Bank update',client_id:'c1',clients:{name:'Eldersburg Arthritis LLC'},status:'planned'},{id:'w2',title:'Other client',client_id:'c2'}],threads:[{id:'e1',subject:'Test',folder:'inbox',client_id:'c1',mailbox_id:'on'},{id:'e2',subject:'Eldersburg',folder:'inbox',mailbox_id:'off'}]});
 const r=await fetchGlobalResults(db,'elder',['on']);
 assert.equal(r.results[0].href,'/work?client=c1');
 assert.deepEqual(r.results.map(x=>x.id),['c1','p1','g1','w1','e1']);
 const empty=await fetchGlobalResults(db,'',[]);
 assert.deepEqual(empty.results,[]);
});
