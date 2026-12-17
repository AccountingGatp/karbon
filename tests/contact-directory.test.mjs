import test from 'node:test';
import assert from 'node:assert/strict';
import { pagination, selectPage, contactKey, categoryLabel, defaultContactForm } from '../lib/contact-directory.ts';

test('pagination covers all 418 contacts with exact final range',()=>{
 assert.deepEqual(pagination(418,1,50),{pages:9,current:1,first:1,last:50});
 assert.deepEqual(pagination(418,9,50),{pages:9,current:9,first:401,last:418});
 assert.deepEqual(pagination(418,99,50),pagination(418,9,50));
});
test('zero results, page size changes and valid boundaries',()=>{
 assert.deepEqual(pagination(0,99,50),{pages:1,current:1,first:0,last:0});
 assert.equal(pagination(273,1,25).pages,11);
 assert.equal(pagination(145,2,100).last,145);
});
test('distinct identities for people and clients and persistent cross-page selection',()=>{
 const a={record_type:'client',id:'same'}, b={record_type:'contact',id:'same'},c={record_type:'contact',id:'other'};
 assert.notEqual(contactKey(a),contactKey(b));
 let selected=selectPage({},[a,b],true);
 selected=selectPage(selected,[c],true);
 assert.equal(Object.keys(selected).length,3);
 selected=selectPage(selected,[a,b],false);
 assert.deepEqual(Object.values(selected),[c]);
});
test('classification and add-contact defaults preserve unknown types',()=>{
 assert.equal(categoryLabel(null),'Unclassified');
 assert.equal(categoryLabel('__unclassified__'),'Unclassified');
 assert.equal(categoryLabel('Billing Weekly'),'Billing Weekly');
 assert.equal(defaultContactForm('o').kind,'Organization');
 assert.equal(defaultContactForm().type,'p');
});
