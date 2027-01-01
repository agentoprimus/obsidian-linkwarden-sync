// Attacks of an outside review (2027-01-01) on "text below a note stays": records older than the note, pictures, PDFs, empty templates.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { syncLinks } from '../src/core/sync';
import { hashText } from '../src/core/text';
import { pictureCode } from '../src/core/pictures';
const md = (h: string) => h.replace(/<br>/g, '\n\n').replace(/<img src="([^"]*)">/g, '![p]($1)').replace(/<[^>]+>/g, '').trim();
const link = (o: any = {}): any => ({ id: 5, name: 'T', url: 'https://e.com/p', description: 'd', type: 'url', collectionId: 1, collection: { id: 1, name: 'R', parentId: null }, tags: [], createdAt: '2026-12-01T10:00:00.000Z', updatedAt: '2026-12-01T10:00:00.000Z', readable: 'x', ...o });
const hl = (id: number, text: string, comment: string | null = null, u = '1'): any => ({ id, color: 'y', text, comment, startOffset: id, endOffset: id, createdAt: '', updatedAt: u });
const vault = () => { const files = new Map<string, string>(); return { files, hook: null as any, port: {
	ensureFolder: async (p: string) => p, exists: async (p: string) => files.has(p), isNote: (p: string) => files.has(p),
	create: async (p: string, t: string) => { files.set(p, t); }, read: async (p: string) => files.get(p) ?? '',
	replace: async (p: string, t: string, h: string) => { if (hashText(files.get(p) ?? '') !== h) return false; files.set(p, t); return true; } } }; };
const base: any = { folder: 'L', onlyWithHighlights: false, includeContent: true, updateMode: 'update', fileNameTemplate: '', noteTemplate: '', tagPrefix: '' };
const P = 'L/T.md';
let gets = 0;
const go = (v: any, rec: any, l: any, html: string, hs: any[] = [], set: any = {}, pic?: any, discard?: string) => syncLinks([l], { ...base, ...set }, rec, v.port, { highlights: async () => hs, readableHtml: async () => { gets++; return html; } }, 'https://lw', md, undefined, undefined, undefined, discard, false, pic);
const up = (n: number, o: any = {}) => link({ updatedAt: `2026-12-${10 + n}T00:00:00.000Z`, ...o });
const count = (s: string, x: string) => s.split(x).length - 1;
const pending = link({ readable: null });

for (const mode of ['update', 'create-once']) {
	test(`L1 ${mode}: two records, article text came on A, the user edits INSIDE it, B syncs: article doubled?`, async () => {
		const v = vault(), A: any = {}, B: any = {};
		await go(v, A, pending, '', [], { updateMode: mode }); Object.assign(B, structuredClone(A));
		await go(v, A, up(1), 'First para<br>Second para<br>Third para', [], { updateMode: mode });
		v.files.set(P, v.files.get(P)!.replace('Second para', 'Second ==para== (my remark)'));
		const mine = v.files.get(P)!;
		const r = await go(v, B, up(1), 'First para<br>Second para<br>Third para', [], { updateMode: mode });
		assert.equal(count(v.files.get(P)!, 'First para'), 1, JSON.stringify(r) + v.files.get(P)); assert.equal(v.files.get(P), mine);
	});
	test(`L2 ${mode}: two records, text came on A, server text corrected, B syncs: doubled?`, async () => {
		const v = vault(), A: any = {}, B: any = {};
		await go(v, A, pending, '', [], { updateMode: mode }); Object.assign(B, structuredClone(A));
		await go(v, A, up(1), 'First para<br>Secnd para', [], { updateMode: mode });
		await go(v, B, up(2), 'First para<br>Second para', [], { updateMode: mode });
		assert.equal(count(v.files.get(P)!, 'First para'), 1, v.files.get(P));
	});
}
test('L3: highlights last in the template: a comment changed / highlight deleted after A wrote it: B leaves the old one as "own text"', async () => {
	const set = { noteTemplate: '---\nlinkwarden_id: {{id}}\n---\n# {{title}}\n\n{{content}}\n\n{{highlights}}\n' };
	for (const last of [[hl(1, 'one'), hl(2, 'two', 'new comment', '2')], [hl(1, 'one')]]) {
		const v = vault(), A: any = {}, B: any = {};
		await go(v, A, link(), 'text', [hl(1, 'one')], set); Object.assign(B, structuredClone(A));
		await go(v, A, link(), 'text', [hl(1, 'one'), hl(2, 'two', 'old comment')], set);
		await go(v, B, up(2), 'text', last, set);
		const t = v.files.get(P)!; assert.equal(count(t, '> two'), 1, t); // deleted on the server, written by A, unknown to B: it stays, once
	}
});
test('L4: synced_date at the end, template extended on both devices on different days', async () => {
	const t0 = '---\nlinkwarden_id: {{id}}\n---\n# {{title}}\n', t1 = t0 + '\nSynced {{synced_date}}\n', v = vault(), A: any = {}, B: any = {};
	await go(v, A, link(), 'x', [], { noteTemplate: t0 }); Object.assign(B, structuredClone(A));
	await go(v, A, link(), 'x', [], { noteTemplate: t1 });
	v.files.set(P, v.files.get(P)!.replace(/Synced .*/, 'Synced 2026-12-30')); A['5'].hash = hashText(v.files.get(P)!);
	await go(v, B, link(), 'x', [], { noteTemplate: t1 });
	assert.equal(count(v.files.get(P)!, 'Synced'), 1, v.files.get(P));
});
test('L5: own text that equals lines of the article: reported as kept on EVERY sync, article loaded every time', async () => {
	const v = vault(), A: any = {};
	await go(v, A, link(), 'First para<br>Second para');
	v.files.set(P, v.files.get(P)! + '\n---\n');
	gets = 0; const kept = [];
	for (let i = 0; i < 4; i++) kept.push((await go(v, A, up(1), 'First para<br>Second para<br>x')).kept);
	assert.deepEqual([kept, gets], [[0, 0, 0, 0], 1]); // a separator line says nothing: the note is updated
});
test('L5b: a separator line alone below the note stops updates', async () => {
	const v = vault(), A: any = {};
	await go(v, A, link(), 'First para');
	v.files.set(P, v.files.get(P)! + '\n---\n');
	assert.equal((await go(v, A, up(1), 'First para changed')).updated, 1);
});
test('L6: two new devices with their own records, own text below, A updated: does B follow and keep updating?', async () => {
	const v = vault(), A: any = {}, B: any = {};
	await go(v, A, link(), 'one'); Object.assign(B, structuredClone(A));
	v.files.set(P, v.files.get(P)! + '\nmy words\n');
	await go(v, A, up(1), 'two');
	const r1 = await go(v, B, up(1), 'two'), r2 = await go(v, B, up(2), 'three');
	assert.deepEqual([r1.kept, r2.updated], [0, 1]);
});
test('L7: template of only {{highlights}}: part becomes empty, then a new highlight', async () => {
	const v = vault(), A: any = {}, set = { noteTemplate: '{{highlights}}' };
	await go(v, A, link(), '', [hl(1, 'one')], set);
	v.files.set(P, v.files.get(P)! + '\n\nmy words\n');
	await go(v, A, up(1), '', [], set); assert.match(v.files.get(P)!, /my words/);
	const r = await go(v, A, up(2), '', [hl(3, 'three')], set);
	assert.match(v.files.get(P)!, /> three[^]*my words/, JSON.stringify(r));
});
const pics = (down: { v: boolean }, onLoad?: () => void) => { const f = new Map<string, string>(); return { find: (c: string) => f.get(c) ?? null,
	load: async () => { onLoad?.(); if (down.v) throw new Error('down'); const b = new Uint8Array(200); b.set([0x89, 80, 78, 71, 13, 10, 26, 10]); return b.buffer; }, save: async (n: string) => { f.set(pictureCode(n)!, n); return n; } }; };
const H = 'text <img src="https://x.org/a.png"> end';
for (const updateMode of ['update', 'create-once']) for (const late of [false, true]) test(`L8 ${updateMode} ${late ? 'late pictures' : 'new note'}: own words typed while the pictures load: do the pictures come?`, async () => {
	{
		const v = vault(), A: any = {}, down = { v: late }; let armed = !late;
		const p = pics(down, () => { if (armed) { armed = false; v.files.set(P, v.files.get(P)! + '\nmy words\n'); } });
		await go(v, A, link(), H, [], { savePictures: true, updateMode }, p);
		if (late) { down.v = false; armed = true; A['5'].pics = [0, 0]; await go(v, A, link(), H, [], { savePictures: true, updateMode }, p); }
		for (let i = 0; i < 2; i++) await go(v, A, link(), H, [], { savePictures: true, updateMode }, p);
		const t = v.files.get(P)!; assert.match(t, /my words/); assert.match(t, /-pic/, `${updateMode} late=${late} ${JSON.stringify(A)}`);
	}
});
test('L9 ok?: late pictures, pasted picture below, CRLF, moved folder, at stays right', async () => {
	for (const crlf of [false, true]) {
		const v = vault(), A: any = {}, down = { v: true }, p = pics(down), tail = '\n![p](https://x.org/a.png) mine\n![[own.png]]\n';
		await go(v, A, link(), H, [], { savePictures: true }, p);
		let t = v.files.get(P)! + tail; if (crlf) t = t.replace(/\n/g, '\r\n'); v.files.set(P, t);
		down.v = false; A['5'].pics = [0, 0];
		await go(v, A, link(), H, [], { savePictures: true }, p);
		t = v.files.get(P)!; assert.equal(count(t, 'https://x.org/a.png'), 1); assert.match(t, /-pic/);
		v.files.set(P, t.replace(/\]\(a-pic/, '](Files/a-pic'));
		const r = await go(v, A, up(1, { readable: 'unavailable', description: 'new d' }), '', [], { savePictures: true }, p);
		t = v.files.get(P)!; assert.equal(r.updated, 1, JSON.stringify(r)); assert.equal(count(t, 'mine'), 1); assert.match(t, /new d[^]*text !\[p\]\(a-pic[^]*end[^]*mine/);
		await go(v, A, up(2), 'other', [], { savePictures: true }, p); t = v.files.get(P)!; assert.equal(count(t, 'mine'), 1); assert.match(t, /other\n\s*!\[p\]\(https/);
	}
});
test('L10 ok?: keep mode, late article text with own words; discard with no text on the server', async () => {
	const v = vault(), A: any = {}, k = { updateMode: 'create-once' };
	await go(v, A, pending, '', [], k); v.files.set(P, v.files.get(P)! + 'mine\n');
	await go(v, A, up(1), 'Body', [], k); let t = v.files.get(P)!; assert.match(t, /Body\n\nmine\n$/);
	assert.equal((await go(v, A, up(2), 'Body2', [], k)).updated, 0);
	const r = await go(v, A, up(3, { readable: 'unavailable' }), '', [], {}, undefined, P); t = v.files.get(P)!;
	assert.match(t, /Body/); assert.doesNotMatch(t, /mine/); assert.deepEqual(r.errors, []);
});
test('L11: crash before the records were saved, then the user edits the article text', async () => {
	const v = vault(), A: any = {};
	await go(v, A, pending, ''); const disk = structuredClone(A);
	await go(v, A, up(1), 'First para<br>Second para');
	v.files.set(P, v.files.get(P)!.replace('Second para', 'Second para!'));
	await go(v, disk, up(1), 'First para<br>Second para');
	assert.equal(count(v.files.get(P)!, 'First para'), 1, v.files.get(P));
});
test('L12 speed 2-4 MB, upgrade/downgrade records', async () => {
	const v = vault(), A: any = {}, big = Array.from({ length: 40000 }, (_, i) => 'paragraph number ' + i + ' with some more words in it').join('<br>');
	await go(v, A, link(), big); v.files.set(P, v.files.get(P)! + '\nmine\n');
	const s = Date.now(); const r = await go(v, A, up(1), big + '<br>more'); const ms = Date.now() - s;
	console.log('ms', ms, v.files.get(P)!.length); assert.equal(r.updated, 1); assert.ok(ms < 3000);
});

for (const updateMode of ['update', 'create-once']) test(`L13 ${updateMode}: ONE device: no text on the server at first, the user pasted the article below; text arrives`, async () => {
	const v = vault(), A: any = {}; await go(v, A, pending, '', [], { updateMode });
	v.files.set(P, v.files.get(P)! + '\nFirst para\n\nSecond **para**\n'); await go(v, A, up(1), 'First para<br>Second para', [], { updateMode });
	assert.equal(count(v.files.get(P)!, 'First para'), 1);
});
test('L14: a table row typed right under our last row is cut off from the table', async () => {
	const v = vault(), A: any = {}, T = '| a | b |\n|---|---|\n| 1 | 2 |'; await go(v, A, link(), T);
	v.files.set(P, v.files.get(P)! + '| 3 | mine |\n'); await go(v, A, up(1, { description: 'new' }), T);
	assert.match(v.files.get(P)!, /\| 1 \| 2 \|\n\| 3 \| mine/);
});
