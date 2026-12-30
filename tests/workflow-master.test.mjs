import test from 'node:test';
import assert from 'node:assert/strict';
import {fetchMasterSnapshot,validateMasterSnapshot,visibleMasterWork} from '../lib/workflow-master.ts';
const id='a'.repeat(24),tid='b'.repeat(24);
const snapshot={version:1,complete:true,projects:[{id,name:'Eldersburg',clientName:'Eldersburg',tasks:[{id:tid,title:'Payment',frequency:'Weekly',hours:'2.5'}]}]};
test('validates complete snapshot before applying it',()=>{
 assert.deepEqual(validateMasterSnapshot(snapshot),snapshot);
 assert.throws(()=>validateMasterSnapshot({...snapshot,complete:false}));
 assert.throws(()=>validateMasterSnapshot({...snapshot,projects:[snapshot.projects[0],snapshot.projects[0]]}));
});
test('request failures cannot create an empty snapshot',async()=>{
 await assert.rejects(fetchMasterSnapshot('token',async()=>new Response('{}',{status:500})));
 const data=await fetchMasterSnapshot('token',async(url,opts)=>{assert.equal(opts.headers.Authorization,'Bearer token');assert.equal(opts.redirect,'error');return Response.json(snapshot);});
 assert.deepEqual(data,snapshot);
});
test('only current master items shown for linked clients; legacy projects still supported',()=>{
 assert.equal(visibleMasterWork({clients:{workflow_project_id:id},workflow_master_id:tid}),true);
 assert.equal(visibleMasterWork({clients:{workflow_project_id:id}}),false);
 assert.equal(visibleMasterWork({workflow_archived:true}),false);
 assert.equal(visibleMasterWork({clients:{work_project_hidden:true}}),false);
 assert.equal(visibleMasterWork({clients:{name:'Other client'}}),true);
});
