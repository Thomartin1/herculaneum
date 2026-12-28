import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { parse } from 'parse5';
import { renderIndex, renderDoc, renderShared, renderLogin, renderDevice } from '../src/ui.js';
import { tagged } from '../app/comments.js';

const EVIL = `"><img src=x onerror=alert(1)></script></title></option><script>evil()</script>'`;
const who = { name: EVIL, email: 'a@b.co' };
const all = (n, out = []) => { if (n.tagName) out.push(n); for (const c of n.childNodes ?? []) all(c, out); return out; };
const attr = (n, k) => n.attrs.find((a) => a.name === k)?.value;
const scripts = (html) => all(parse(html)).filter((n) => n.tagName === 'script' && attr(n, 'type') !== 'application/json').map((n) => n.childNodes[0]?.value ?? '');
const props = (html) => JSON.parse(all(parse(html)).find((n) => n.tagName === 'script' && attr(n, 'id') === 'herc-props').childNodes[0].value);
function clean(html) {
  const els = all(parse(html));
  assert.equal(els.filter((n) => n.tagName === 'img').length, 0);
  assert.equal(els.filter((n) => n.attrs.some((a) => a.name === 'onerror')).length, 0);
  assert.ok(!scripts(html).some((s) => s === 'evil()'));
  for (const s of scripts(html)) new vm.Script(s); // parses
  return els;
}
const doc = (x) => ({ id: 'd1', title: 'T', rev: 1, role: 'owner', via: 'member', collection: null, updatedAt: 1, ...x });

test('home: hostile text stays text, results, groups, links and scripts', () => {
  const note = (kind, ref) => ({ id: 1, docId: 'd1', title: EVIL, kind, actorName: EVIL, ref, at: 1 });
  const html = renderIndex({
    docs: [doc({ title: EVIL, collection: EVIL, snippet: EVIL }), doc({ id: 'd2', title: 'Two', via: 'company' })],
    q: '', templates: [{ id: EVIL, title: EVIL }], notifications: [note('mention', 'c1'), note('proposal', 'p1'), note('share', null)],
  }, who);
  const hrefs = clean(html).filter((n) => n.tagName === 'a').map((n) => attr(n, 'href'));
  assert.deepEqual(hrefs, ['/workspaces', '/account', '/d/d1?c=c1', '/d/d1', '/d/d1', '/d/d1', '/d/d2']);
  assert.equal(props(html).who.name, EVIL, 'the browser gets hostile text back unchanged from the inert JSON');
  assert.equal(props(html).docs[0].title, EVIL);
  assert.match(html, /shared with everyone/); assert.match(html, /Not in a collection/); assert.match(html, /Mark all read/);
  const found = renderIndex({ docs: [], q: EVIL, templates: [], notifications: [] }, who);
  assert.equal(attr(clean(found).find((n) => attr(n, 'name') === 'q'), 'value'), EVIL);
  assert.match(renderIndex({ docs: [] }, who), /pherc push/);
});

test('document, sign-in and device pages: scripts parse and nothing breaks out', () => {
  const html = renderDoc({ id: 'd1', title: EVIL, html: EVIL }, who, { role: 'owner', unread: 3 });
  clean(html); assert.match(html, /id="unread"[^]*aria-label="3"[^]*<\/number-flow-react> unread/, 'the count is a rolling number that a screen reader reads whole');
  assert.doesNotMatch(renderDoc({ id: 'd1', title: 'T' }, who, { role: 'viewer', unread: 0 }), /unread</);
  clean(renderLogin({ local: true, google: true, oidc: EVIL })); clean(renderDevice(who));
  assert.match(renderDevice(who), /<code>pherc login/);
});

test('shared page: only the sandboxed frame, which loads the document from its own address', () => {
  const html = renderShared({ id: 'd1', title: EVIL, html: `<p>hi</p>${EVIL}`, members: { 'user-id': { role: 'owner' } } }, { token: 'T'.repeat(24) });
  const els = clean(html);
  const frames = els.filter((n) => n.tagName === 'iframe');
  assert.equal(frames.length, 1);
  assert.equal(attr(frames[0], 'sandbox'), 'allow-scripts');
  assert.equal(attr(frames[0], 'src'), `/s/${'T'.repeat(24)}/frame`);
  assert.equal(attr(frames[0], 'srcdoc'), undefined);
  assert.doesNotMatch(html, /<p>hi<\/p>/, 'the page itself holds no document text');
  assert.ok(els.some((n) => attr(n, 'name') === 'robots' && /noindex/.test(attr(n, 'content'))));
  assert.doesNotMatch(html, /user-id|\/api\/|Sign out/);
});

test('comments: tagged names are marked, and every piece stays text for the page to escape', () => {
  const people = [{ id: 'u1', name: 'Zoé <b>', agent: false }, { id: 'u2', name: 'Ann Lee', agent: false }, { id: 'claude', name: 'claude', agent: true }];
  const run = (c) => tagged(c, { pp: people, nm: {} });
  assert.deepEqual(run({ body: 'Hi @Zoé <b> and @ann lee, @Annie x@Ann', people: ['u1', 'u2'] }), [
    { text: 'Hi ', at: false }, { text: '@Zoé <b>', at: true }, { text: ' and ', at: false }, { text: '@ann lee', at: true }, { text: ', @Annie x@Ann', at: false }]);
  assert.deepEqual(run({ body: '@claude <i>', mentions: ['claude'] }), [{ text: '@claude', at: true }, { text: ' <i>', at: false }]);
  assert.deepEqual(run({ body: '@Ann Lee' }), [{ text: '@Ann Lee', at: false }]);
});
