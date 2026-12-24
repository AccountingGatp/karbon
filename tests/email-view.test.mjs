import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
register('./helpers/loader.mjs', import.meta.url);
const { cleanCid, linkify, safeImage, safeLink, usedCids } = await import('../lib/email-html.ts');
const { addInlineImages, attachmentHeaders, fileSize, realFiles } = await import('../lib/attachments.ts');
const { walk } = await import('../lib/gmail.ts');

test('email view: only safe links survive', () => {
  assert.equal(safeLink('https://a.com/x?y=1'), 'https://a.com/x?y=1');
  assert.equal(safeLink('//a.com/x'), 'https://a.com/x');
  assert.equal(safeLink('www.a.com'), 'https://www.a.com');
  assert.equal(safeLink('mailto:a@b.com'), 'mailto:a@b.com');
  for (const bad of ['javascript:alert(1)', ' java\nscript:alert(1)', 'data:text/html,x', 'file:///etc', 'vbscript:x', '/settings', '#top', '', null]) assert.equal(safeLink(bad), null, String(bad));
});
test('email view: images from the web, from inside the email, and nothing else', () => {
  const cid = c => '/img/' + c;
  assert.equal(safeImage('http://a.com/l.png', cid), 'https://a.com/l.png');
  assert.equal(safeImage('cid:logo%40x', cid), '/img/logo@x');
  assert.match(safeImage('data:image/png;base64,AA', cid), /^data:image/);
  for (const bad of ['data:text/html,x', 'javascript:x', '/api/sync', 'x.png', null]) assert.equal(safeImage(bad, cid), null);
  assert.equal(cleanCid('<logo@x>'), 'logo@x');
  assert.deepEqual(usedCids('<img src="cid:a@x"><img src=cid:b%40x><div style="background:url(cid:a@x)">'), ['a@x', 'b@x']);
});
test('email view: links in plain-text emails', () => {
  assert.deepEqual(linkify('See https://a.com/x. Or (www.b.co/y(1)) mail me@c.com!'), [
    { text: 'See ' }, { text: 'https://a.com/x', href: 'https://a.com/x' }, { text: '. Or (' }, { text: 'www.b.co/y(1)', href: 'https://www.b.co/y(1)' },
    { text: ') mail ' }, { text: 'me@c.com', href: 'mailto:me@c.com' }, { text: '!' }]);
  assert.deepEqual(linkify(''), []);
});
const enc = s => Buffer.from(s).toString('base64url');
const img = (name, cid, id, size = 10) => ({ mimeType: 'image/png', filename: name, headers: [{ name: 'Content-ID', value: `<${cid}>` }], body: { attachmentId: id, size } });
test('email view: signature logos are not listed as attachments; real files are', () => {
  const r = walk({ mimeType: 'multipart/mixed', parts: [
    { mimeType: 'text/html', body: { data: enc('<p>Hi</p><img src="cid:logo@x">') } },
    img('image001.png', 'logo@x', 'A1'), img('', 'unnamed@x', 'A2'), img('photo.png', 'photo@x', 'A3'),
    { mimeType: 'application/pdf', filename: 'gst.pdf', body: { attachmentId: 'A4', size: 5 } }] });
  assert.deepEqual(realFiles(r.att).map(a => a.name), ['image.png', 'photo.png', 'gst.pdf']);
  assert.equal(r.att[0].inline, true);
});
test('email view: older emails get their logos without losing saved files', () => {
  const saved = [{ id: 'old1', name: 'image001.png', size: 10, type: 'image/png' }, { id: 'old2', name: 'gst.pdf', size: 5, type: 'application/pdf' }];
  const found = [{ id: 'n1', name: 'image001.png', size: 10, type: 'image/png', cid: 'logo@x', inline: true }, { id: 'n2', name: 'gst.pdf', size: 5, type: 'application/pdf' }, { id: 'n3', name: 'image.png', size: 9, type: 'image/png', cid: 'b@x', inline: true }];
  assert.deepEqual(addInlineImages(saved, found), [{ ...saved[0], cid: 'logo@x', inline: true }, saved[1], found[2]]);
});
test('attachments: only harmless files open in the browser', () => {
  assert.match(attachmentHeaders({ name: 'a.pdf', type: 'application/pdf' })['Content-Disposition'], /^inline/);
  for (const type of ['text/html', 'image/svg+xml', 'application/xhtml+xml', 'text/xml', undefined]) assert.match(attachmentHeaders({ name: 'x', type })['Content-Disposition'], /^attachment/, type);
  assert.equal(attachmentHeaders({ name: 'x.html', type: 'text/html' })['Content-Type'], 'application/octet-stream');
  assert.match(attachmentHeaders({ name: 'x', type: 'image/svg+xml' })['Content-Security-Policy'], /sandbox/);
  assert.equal(attachmentHeaders({ name: "a'b.pdf", type: 'application/pdf' })['Content-Disposition'], "inline; filename*=UTF-8''a%27b.pdf");
  assert.equal(fileSize(2048), '2 KB');
});
