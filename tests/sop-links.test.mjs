import test from 'node:test';
import assert from 'node:assert/strict';
import { parseLegacySop, readSop, writeSop } from '../lib/work-projects.ts';
test('four pasted links with inline and preceding names become separate SOPs',()=>{
 const legacy='MSO Fee -\nhttps://docs.google.com/document/d/a/edit?usp=sharing\n\nReimbursement -\nhttps://docs.google.com/document/d/b/edit\n\nEncounter fee-\n1. Encounter fee updation in books - https://docs.google.com/document/d/c/edit?tab=t.0\n2. Encounter Fee classwise-\nhttps://docs.google.com/document/d/d/edit?tab=t.0';
 const result=readSop(legacy);
 assert.deepEqual(result.links.map(s=>s.title),['MSO Fee','Reimbursement','Encounter fee updation in books','Encounter Fee classwise']);
 assert.equal(result.links.length,4);
 assert.equal(result.notes,'Encounter fee-');
 assert.equal(result.links[2].url,'https://docs.google.com/document/d/c/edit?tab=t.0');
 assert.deepEqual(readSop(writeSop(result)),result);
});
test('single existing link and free-form instructions remain readable',()=>{
 assert.deepEqual(readSop('https://example.com/payments').links,[{title:'SOP 1',url:'https://example.com/payments'}]);
 assert.deepEqual(readSop('Review bank statements'),{links:[],notes:'Review bank statements'});
});
test('handles multiple URLs on one line and unsafe protocols',()=>{
 assert.equal(parseLegacySop('https://example.com/a https://example.com/b').links.length,2);
 assert.equal(parseLegacySop('javascript:alert(1)').links.length,0);
 assert.throws(()=>writeSop({links:[{title:'X',url:'javascript:alert(1)'}],notes:''}),/valid HTTP/);
 assert.throws(()=>writeSop({links:[{title:'X',url:'https://example.com/a https://example.com/b'}],notes:''}),/valid HTTP/);
});
test('named links, optional notes, clearing, and editing round-trip',()=>{
 const data={links:[{title:'Payment',url:'https://example.com/a?x=a%20b'},{title:'Reconciliation',url:'https://example.com/b'}],notes:'Run monthly'};
 assert.deepEqual(readSop(writeSop(data)),data);
 assert.deepEqual(readSop(writeSop({links:[],notes:''})),{links:[],notes:''});
});
