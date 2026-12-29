import test from 'node:test';
import assert from 'node:assert/strict';
import { groupProjects, projectStatus, safeSopUrl, taskCompletionStatus } from '../lib/work-projects.ts';
const row = (id, client_id, status, project_status = null) => ({ id, client_id, title:id, status, clients:{name:client_id,project_status} });
test('one project contains every existing client work item without modifying records',()=>{
 const items=[row('a','elder','planned'),row('b','elder','waiting'),row('c','other','planned'),row('d',null,'review')];
 const before=JSON.stringify(items);
 const projects=groupProjects(items);
 assert.equal(projects.length,2);
 assert.deepEqual(projects[0].items.map(x=>x.id),['a','b']);
 assert.equal(projects[0].status,'waiting');
 assert.equal(JSON.stringify(items),before);
});
test('explicit project status does not change task statuses; all done derives completed',()=>{
 const items=[row('a','elder','planned','progress'),row('b','elder','waiting','progress')];
 assert.equal(projectStatus(items),'progress');
 assert.deepEqual(items.map(x=>x.status),['planned','waiting']);
 assert.equal(projectStatus([row('c','other','done')]),'done');
 assert.equal(projectStatus([row('c','other','done'),row('d','other','planned')]),'planned');
});
test('SOP links permit only HTTP(S)',()=>{
 assert.equal(safeSopUrl('https://docs.google.com/document/d/example'), 'https://docs.google.com/document/d/example');
 assert.equal(safeSopUrl('javascript:alert(1)'),null);
 assert.equal(safeSopUrl('First open the bank portal'),null);
});

test('project checkbox completes and reopens only the selected work item',()=>{
 const before=[{...row('a','elder','planned','progress'),sop:'https://example.com/sop',assignee:'p1'},row('b','elder','waiting','progress')];
 const checked=before.map(x=>x.id==='a'?{...x,status:taskCompletionStatus(x.status,true)}:x);
 assert.equal(checked[0].status,'done');
 assert.equal(checked[0].sop,before[0].sop);
 assert.equal(checked[0].assignee,before[0].assignee);
 assert.deepEqual(checked[1],before[1]);
 assert.equal(groupProjects(checked)[0].status,'progress');
 assert.equal(groupProjects(checked)[0].items.filter(x=>x.status==='done').length,1);
 assert.equal(taskCompletionStatus('done',false),'progress');
 assert.equal(taskCompletionStatus('waiting',false),'waiting');
});
