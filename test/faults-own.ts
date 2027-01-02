// Like faults.ts, for what only Linkwarden Sync has: highlights, and the article text that comes later or goes away.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { api, article, desk, PNG, type Desk } from './kit';
import { LinkwardenClient } from '../src/core/api';
import { hashText } from '../src/core/text';
const P = 'W/T.md', text = (d: Desk, p = P) => d.v.text(p) as string, set = (d: Desk, o: object, i = 0) => { Object.assign(d.articles[i]!, o); d.articles[i]!.n++; };

test('faults: highlights: comments and order, a changed comment, an odd or failed answer', async () => {
	const d = await desk([article(7, { quotes: [['one\ntwo', 'my view'], ['three', '']] })]); await d.sync(); assert.match(text(d), /> one\n> two\n\nmy view\n\n> three/);
	d.articles[0]!.quotes[0] = ['one\ntwo', 'changed']; await d.sync(); assert.match(text(d), /> two\n\nchanged/);
	for (const a of [{ json: { status: 'maintenance' } }, { status: 500, json: {} }, { text: '<html>' }]) { const t = text(d); d.before = (q) => (q.url.includes('highlights') ? a : undefined); assert.match(await d.sync(), /1 failed/); assert.equal(text(d), t); } d.before = null;
	d.before = (q) => { if (!q.url.includes('highlights')) return undefined; const a = api.answer(q, d.articles); a.json.response.reverse(); return a; }; d.articles[0]!.quotes.push(['four', '']); await d.sync(); assert.match(text(d), /two[^]*three[^]*four/);
});
test('faults: the article text: a failed request is not "no text"; without it on the server the note keeps it, pictures and own text too', async () => {
	const A = 'https://x.org/a.png', d = await desk([article(7, { html: `first words <img src="${A}"> last words`, title: 'T' })], { savePictures: true }); d.web[A] = 'down'; await d.sync(); d.web[A] = PNG; d.v.put(P, text(d) + '\nmine\n'); d.rec['7'].pics = [0, 0]; await d.sync(); assert.match(text(d), /a-pic/);
	const t = text(d); d.before = (q) => (q.url.includes('archives') ? { status: 500, json: {} } : undefined); set(d, {}); assert.match(await d.sync(), /1 failed/); assert.equal(text(d), t); d.before = null;
	const a = d.articles[0]!, html = a.html; d.v.put(P, t.replace('](a-pic', '](Files/2027/a-pic').replace(/\n/g, '\r\n')); set(d, { html: '', title: 'New', quotes: [['quote', '']] }); await d.sync(); assert.match(text(d), /title: "New"[^]*> quote\n\nfirst words !\[p\]\(a-pic\w{14}\.png\) last words\n\s*mine/);
	set(d, { html }); await d.sync(); assert.equal(text(d).split('first words').length, 2);
});
test('faults: the server has no text and the user edited it in the note', async () => {
	const d = await desk([article(7, { html: 'first words' })]); await d.sync(); d.v.put(P, text(d).replace('first', 'very first')); const t = text(d); set(d, { html: '', quotes: [['quote', '']] }); await d.sync(); assert.equal(text(d), t);
	const m = await d.sync({ id: 7, path: P }); assert.match(m, /could be lost/); assert.equal(text(d), t);
});
test('faults: "Keep my note": article text that comes later is added once; nothing else changes the note', async () => {
	const d = await desk([article(7, { html: '' })], { updateMode: 'create-once' }); await d.sync(); d.v.put(P, text(d) + '\nmine\n'); set(d, { html: 'late text' }); await d.sync(); assert.match(text(d), /late text\n+mine/); const t = text(d);
	for (const o of [{ html: 'changed' }, { title: 'New' }, { quotes: [['q', '']] }]) { set(d, o); await d.sync(); assert.equal(text(d), t); } assert.equal(d.rec['7'].hash, hashText(t.replace(/\n+mine\n$/, '')));
});
test('faults: another Linkwarden server: the same number is another link', async () => {
	for (const old of [false, true]) { const d = await desk([article(7)]); await d.sync(); if (old) { delete d.rec['7'].created; delete d.rec['7'].hash; } const t = text(d); set(d, { title: 'Else', url: 'https://z.org/', created: '2020-01-01T00:00:00' }); await d.sync(); assert.equal(text(d), t); if (old) assert.equal(d.rec['7'].created, undefined); assert.match(await d.sync({ id: 7, path: P }), /does not belong/); assert.equal(text(d), t); }
	const d = await desk([article(7, { title: 'Here' })]), other = '---\nurl: "https://other.org/"\nlinkwarden_id: 7\n---\nnotes'; d.v.put('Old/A.md', other); await d.sync(); assert.equal(text(d, 'Old/A.md'), other); assert.equal(d.rec['7'].path, 'W/Here.md');
});
test('faults: a cursor that does not move forward ends the list', async () => {
	let n = 0; const c = new LinkwardenClient(async () => { if (++n > 20) throw new Error('endless'); return { status: 200, json: { data: { links: [{ id: 1 }], nextCursor: n % 2 ? 5 : 3 } } }; }, 'https://w', 't'); await c.listLinks(); assert.equal(n, 2);
});
test('faults: a note of an old version, without a hash: a joined paragraph is an edit', async () => {
	const d = await desk([article(7, { html: 'one<br>two' })]); await d.sync(); const t = text(d).replace('one\n\ntwo', 'one two'); d.v.put(P, t); d.app.stored = JSON.stringify({ ...d.plugin.settings, synced: { 7: { path: P, signature: d.rec['7'].signature } } }); await d.open(); await d.sync(); set(d, { html: 'three' }); await d.sync(); assert.equal(text(d), t);
});
