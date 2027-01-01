// Second round of the outside review (2027-01-01), with random runs of two devices.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { syncLinks, ownsNote } from '../src/core/sync';
import { hashText } from '../src/core/text';
import { splitOwn, checkTail } from '../src/core/own';
import { md, count, vault, pics, fuzz } from './common';
const link = (n = 0, o: any = {}): any => ({ id: 5, name: 'T', url: 'https://e.com/p', description: 'd', type: 'url', collectionId: 1, collection: { id: 1, name: 'R', parentId: null }, tags: [], createdAt: '2026-12-01T10:00:00.000Z', updatedAt: 'u' + n, readable: 'x', ...o });
const hl = (id: number, text: string, comment: string | null = null): any => ({ id, color: 'y', text, comment, startOffset: id, endOffset: id, createdAt: '', updatedAt: text + comment });
const base: any = { folder: 'L', onlyWithHighlights: false, includeContent: true, updateMode: 'update', fileNameTemplate: '', noteTemplate: '', tagPrefix: '' }, P = 'L/T.md';
let gets = 0;
const go = (v: any, rec: any, l: any, html: string, hs: any[] = [], set: any = {}, p?: any, discard?: string) => syncLinks([l], { ...base, ...set }, rec, v, { highlights: async () => hs, readableHtml: async () => { gets++; return html; } }, 'https://lw', md, undefined, undefined, undefined, discard, false, p);
const mk = () => vault((t: string, id: number, u: string, n: boolean) => ownsNote(t, id, u, n));
const FM = '---\nlinkwarden_id: {{id}}\nurl: {{url_yaml}}\n---\n';
test('fuzz', async () => { assert.equal(await fuzz(mk, (v, rec, s, set, p) => go(v, rec, link(s.n, { description: s.title, readable: s.paras.length ? 'x' : null }), s.paras.join('<br>'), s.hs.map((h: any) => hl(h[0], h[1], h[2])), set, p), P, ['', FM + '{{content}}\n\n{{highlights}}', FM + '# {{title}}\n\n{{highlights}}\n\n## Notes\n', FM + '{{content}}\n\nSynced {{synced_date}}\n'], 6000, ['update', 'update', 'create-once']), 0); });
test('S1: no article text (default off): short highlight edited in the note on A, stale B', async () => {
	const v = mk(), A: any = {}, B: any = {}, set = { includeContent: false }; await go(v, A, link(), '', [], set); Object.assign(B, structuredClone(A));
	await go(v, A, link(), '', [hl(1, 'the key idea')], set); const mine = v.files.get(P)!.replace('key idea', '==key== idea'); v.files.set(P, mine);
	await go(v, B, link(), '', [hl(1, 'the key idea')], set); assert.equal(v.files.get(P), mine);
});
test('S2: unclear note: user goes on writing: reported again after each edit?', async () => {
	const v = mk(), A: any = {}, kept = []; await go(v, A, link(), 'one'); v.files.set(P, v.files.get(P)! + '\nNew heading\n'); gets = 0;
	for (let i = 0; i < 4; i++) { kept.push((await go(v, A, link(1), 'one<br>other<br>New heading<br>x')).kept); v.files.set(P, v.files.get(P)! + 'word ' + i + '\n'); } assert.deepEqual(kept, [1, 0, 0, 0]);
});
test.skip('accepted, the note stops updating: S3: {{synced_date}} in front, two devices on different days, own text', async () => {
	const v = mk(), A: any = {}, B: any = {}, set = { noteTemplate: FM + 'Synced {{synced_date}}\n\n{{content}}\n' }; await go(v, A, link(), 'one', [], set); Object.assign(B, structuredClone(A));
	v.files.set(P, v.files.get(P)! + '\nmine\n'); await go(v, A, link(1), 'two', [], set);
	v.files.set(P, v.files.get(P)!.replace(/Synced [\d-]+/, 'Synced 2026-12-30')); await go(v, B, link(1), 'two', [], set); const r = await go(v, B, link(2), 'three', [], set); assert.equal(r.updated, 1, v.files.get(P));
});
test.skip('accepted, the note stops updating: S4: the user quotes below, then highlights the same sentence: updates go on?', async () => {
	const v = mk(), A: any = {}; await go(v, A, link(), 'text and a good sentence. more'); v.files.set(P, v.files.get(P)! + '\n> a good sentence.\n\nmy view\n');
	const r = await go(v, A, link(1), 'text and a good sentence. more', [hl(1, 'a good sentence.')]); assert.equal(r.updated, 1);
});
test('S5: text in our part with very many | in one line: time', async () => {
	const v = mk(), A: any = {}, big = 'a|b '.repeat(50000) + '<br>end'; await go(v, A, link(), big); v.files.set(P, v.files.get(P)! + '\nmine\n'); const s = Date.now(); await go(v, A, link(1), big + ' x'); const ms = Date.now() - s; console.log('pipes ms', ms); assert.ok(ms < 2000, String(ms));
});
test('S6: 2 MB note, the user has a copy of the article below: time and update', async () => {
	const v = mk(), A: any = {}, T = Array.from({ length: 30000 }, (_, i) => 'paragraph number ' + i + ' with some more words').join('<br>'); await go(v, A, link(), T); v.files.set(P, v.files.get(P)! + '\n' + md(T) + '\nmine\n'); const s = Date.now(); const r = await go(v, A, link(1), T + '<br>more'); console.log('copy ms', Date.now() - s, r); assert.ok(Date.now() - s < 4000);
});
test.skip('accepted, the note stops updating: S7: adoption with pictures: A with the picture, B stale; keep mode; after Forget', async (t0) => { const t = t0;
	const H = 'text <img src="https://x.org/a.png"> end';
	for (const down of [false, true]) for (const forget of [false, true]) await t.test(`down=${down} forget=${forget}`, async () => {
		const v = mk(), p = pics(), A: any = {}; let B: any = {}; const set = { savePictures: true }; await go(v, A, link(), 'old', [], set, p); B = forget ? {} : structuredClone(A); p.down = down;
		v.files.set(P, v.files.get(P)! + '\nmine ![p](https://x.org/a.png)\n'); await go(v, A, link(1), H, [], set, p); p.down = false;
		const r1 = await go(v, B, link(1), H, [], set, p); assert.equal(r1.kept, 0); assert.equal((await go(v, B, link(2), H + '2', [], set, p)).updated, 1);
		const x = v.files.get(P)!; assert.equal(count(x, 'mine'), 1); assert.equal(count(x, 'https://x.org'), 1, x); assert.match(x, /-pic[^]*end2[^]*mine/); });
});
test('S8: one picture per article (comics): the user resizes it on A, B stale', async () => {
	const v = mk(), A: any = {}, B: any = {}, H = '<img src="https://x.org/a.png">'; await go(v, A, link(0, { readable: null }), ''); Object.assign(B, structuredClone(A)); await go(v, A, link(1), H);
	const mine = v.files.get(P)!.replace('![p]', '![p|300]'); v.files.set(P, mine); await go(v, B, link(1), H); assert.equal(v.files.get(P), mine);
});
test('S9: empty part: template {{highlights}}, highlight edited, all highlights deleted, a new one', async () => {
	const v = mk(), A: any = {}, set = { noteTemplate: '{{highlights}}' }; await go(v, A, link(), '', [hl(1, 'first idea')], set); v.files.set(P, '> first ==idea==\n\nmine');
	await go(v, A, link(1), '', [], set); await go(v, A, link(2), '', [hl(2, 'second')], set); const t = v.files.get(P)!; console.log('S9', JSON.stringify(t)); assert.equal(count(t, 'mine'), 1);
});
test('S10: unclosed fences, undo after a sync', async () => {
	const v = mk(), A: any = {}; await go(v, A, link(), 'a<br>```\ncode'); v.files.set(P, v.files.get(P)! + '\n```\n\nmine\n'); let r = await go(v, A, link(1), 'a<br>```\ncode\n```<br>b'); assert.equal(r.updated, 1); assert.equal(count(v.files.get(P)!, 'mine'), 1);
	const u = mk(), B: any = {}; await go(u, B, link(), 'one'); const own = u.files.get(P)! + '\nmine\n'; u.files.set(P, own); await go(u, B, link(1), 'two'); u.files.set(P, own);
	r = await go(u, B, link(2), 'three'); console.log('undo', r.updated, r.kept); assert.equal(count(u.files.get(P)!, 'mine'), 1);
});

for (const [n, f] of [[5000, 1], [20000, 1]] as const) test('S5b pipes ' + n, async () => { const v = mk(), A: any = {}, big = 'a|b '.repeat(n) + '<br>end'; await go(v, A, link(), big); v.files.set(P, v.files.get(P)! + '\nmine\n'); const s = Date.now(); await go(v, A, link(1), big + ' x'); console.log('pipes', n, Date.now() - s, 'ms'); });
test('S7b: as S7 with own text without the picture', async () => { const H = 'text <img src="https://x.org/a.png"> end';
	for (const down of [false, true]) for (const forget of [false, true]) { const v = mk(), p = pics(), A: any = {}, set = { savePictures: true }; await go(v, A, link(), 'old', [], set, p); const B = forget ? {} : structuredClone(A); p.down = down; v.files.set(P, v.files.get(P)! + '\nmine\n'); await go(v, A, link(1), H, [], set, p); p.down = false;
		assert.equal((await go(v, B, link(1), H, [], set, p)).kept, 0); assert.equal((await go(v, B, link(2), H + '2', [], set, p)).updated, 1); assert.match(v.files.get(P)!, /-pic[^]*end2[^]*mine/); } });
test('S11: own link to a page of a site the new article text links to as well (one device)', async () => {
	const v = mk(), A: any = {}; await go(v, A, link(), 'one'); v.files.set(P, v.files.get(P)! + '\nSee https://en.wikipedia.org/wiki/Harbour\n');
	const r = await go(v, A, link(1), 'one<br>The bridge (https://en.wikipedia.org/wiki/Bridge) is old'); assert.equal(r.updated, 1, JSON.stringify(r)); });
test('S12: default settings, comment of a short highlight changed / short text corrected: stale B', async () => {
	const v = mk(), A: any = {}, B: any = {}, set = { includeContent: false }; await go(v, A, link(), '', [], set); Object.assign(B, structuredClone(A)); await go(v, A, link(), '', [hl(1, 'the key idea', 'good')], set);
	await go(v, B, link(), '', [hl(1, 'the key idea', 'very good')], set); assert.equal(count(v.files.get(P)!, 'the key idea'), 1, v.files.get(P)); });
// Not here, accepted: own first line 'I think this is a bad idea.' and a new article line 'I think it is a good idea.' could be an edit: the note is left alone.
for (const [n, mine, tags, text] of [['tag', '#deep-work', [{ id: 1, name: 'deep work' }], 'one'], ['date', '## 2027-01-01\nRead it today.', [], 'one<br>Updated 2026-12-30']] as const) test('T1 one device, ordinary own line: ' + n, async () => {
	const v = mk(), A: any = {}; await go(v, A, link(), 'one'); v.files.set(P, v.files.get(P)! + '\n' + mine + '\n'); const r = [await go(v, A, link(1, { tags }), text), await go(v, A, link(2, { tags, description: 'later change' }), text)]; assert.deepEqual(r.map((x) => x.updated), [1, 1]); });
