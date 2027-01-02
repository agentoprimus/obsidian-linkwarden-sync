// What could damage or lose a note, tried on the whole plugin (main.ts included) with a vault in memory and a made-up server.
// Written after planting faults in the plugin (2027-01-02): each test fails for at least one of them. The same file in all three sync plugins.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { api, article, desk, PNG, type Desk } from './kit';
import { checkTail, joinOwn, splitOwn } from '../src/core/own';
import { findPictures, isDue, pictureCode, pictureName, PictureSaver, pictureType, sameEitherWay } from '../src/core/pictures';
import { hashText, isoDate, renderTemplate, sanitizeFileName, yamlString } from '../src/core/text';
import { noteText } from '../src/core/note';

const P = `${api.folder}/T.md`, K = api.key(7), f = api.idKey === 'freshrss_id', id = f ? '"{{id}}"' : '{{id}}';
const FM = `---\n${api.idKey}: ${id}\nurl: {{url_yaml}}\n---\n`, idLine = (n: number) => `${api.idKey}: ${f ? JSON.stringify(api.key(n)) : n}`;
const grow = (d: Desk, html: string, i = 0) => { const a = d.articles[i]!; a.n++; a.html = html; };
const count = (s: string, x: string) => s.split(x).length - 1;
const text = (d: Desk, p = P) => d.v.text(p) as string;

// ---- what the user writes

test('faults: own text below a note stays exactly as typed', async () => {
	for (const mine of ['\n\t- indented task\n', '\n    code by indentation\n', '\n😀\n', '\n---\n***\n', '\n- [ ] \n', '\n> \n', '\nא שלי ערבי عربي\n', '\r\nwin\r\nrows\r\n', '\n![[own.png]]\n', '\n\n\n\nfar below']) {
		const d = await desk([article(7)]); await d.sync(); d.below(P, mine);
		for (const t of ['two', 'three']) { grow(d, t); assert.match(await d.sync(), / 1 updated/, JSON.stringify(mine)); assert.ok(text(d).endsWith(mine.replace(/^\r?\n/, '')), JSON.stringify([mine, text(d)])); assert.ok(text(d).includes(t)); }
	}
});

test('faults: a few letters typed under the note are not taken for the beginning of the next paragraph', async () => {
	const d = await desk([article(7, { html: 'one' })]); await d.sync(); d.below(P, '\nTh');
	grow(d, 'one<br>There is more'); await d.sync();
	assert.match(text(d), /\nTh\s*$/);
});

test('faults: a table row typed under our table', async () => {
	const t = '| a | b |\n|---|---|\n| 1 | 2 |', d = await desk([article(7, { html: t })], { noteTemplateFile: 'tpl' }); d.v.put('tpl.md', FM + '{{title}}\n\n{{content}}\n'); await d.sync();
	d.below(P, '| 3 | mine |\n'); const mine = text(d); grow(d, t + '<br>more'); await d.sync(); assert.equal(text(d), mine);
});

test('faults: every small edit in our part keeps the note as it is', async () => {
	const edits: [string, (t: string) => string][] = [['property added', (t) => t.replace('---\n', '---\nrating: 5\n')], ['property changed', (t) => t.replace('title: "T"', 'title: "My title"')], ['capitals', (t) => t.replace('text 7', 'Text 7')],
		['paragraph split', (t) => t.replace('text 7', 'text\n7')], ['mark', (t) => t.replace('text 7', '==text== 7')], ['last word deleted', (t) => t.replace(/ 7\n?$/, '\n')], ['text on top', (t) => 'mine\n' + t], ['glued to the last line', (t) => t.trimEnd() + ' mine'], ['below and inside', (t) => t.replace('text 7', 'text, 7') + '\nmine\n'], ['all deleted', () => '']];
	for (const [what, edit] of edits) for (const win of [false, true]) {
		const d = await desk([article(7)]); await d.sync(); let mine = edit(text(d)); assert.notEqual(mine, text(d)); if (win) mine = mine.replace(/\n/g, '\r\n'); d.v.put(P, mine);
		for (let i = 0; i < 3; i++) { grow(d, 'new ' + i); const m = await d.sync(); assert.equal(text(d), mine, what); assert.match(m, /left alone/); await d.open(); }
	}
});

test('faults: words typed while the sync is writing stay', async () => {
	const d = await desk([article(7)]); await d.sync(); grow(d, 'two');
	d.v.beforeProcess = () => d.below(P, '\njust typed\n'); await d.sync(); assert.match(text(d), /text 7[^]*just typed/);
	await d.sync(); assert.match(text(d), /two[^]*just typed/); assert.equal(count(text(d), 'just typed'), 1);
});

test('faults: words typed while the pictures of a changed article are loaded stay', async () => {
	for (const where of ['inside', 'below'] as const) {
		const d = await desk([article(7)], { savePictures: true }); d.web[A] = PNG; await d.sync(); grow(d, `two ${img(A)}`); let typed = false;
		d.before = (q) => { if (q.url === A && !typed) { typed = true; d[where](P, '\njust typed\n'); } }; await d.sync(); assert.ok(typed); assert.equal(count(text(d), 'just typed'), 1);
		await d.sync(); assert.equal(count(text(d), 'just typed'), 1); assert.match(text(d), where === 'inside' ? /just typed[^]*text 7/ : /two[^]*just typed/);
	}
});

test('faults: part of ours becomes empty and full again; own text stays', () => {
	assert.equal(joinOwn('', '\nmine'), '\nmine'); assert.equal(joinOwn('a', '\n😀'), 'a\n\n😀');
	assert.deepEqual(splitOwn('\nmine', hashText('')), { ours: '', tail: '\nmine' });
	assert.deepEqual(checkTail({ ours: 'a\n', tail: '\n😀\n' }, 'b'), { ours: 'a\n', tail: '\n😀\n' });
});

test('faults: a record older than the note: what we wrote ourselves is not kept as own text', () => {
	const own = (tail: string) => ({ ours: 'a\n', tail });
	assert.equal(checkTail(own('\nMy remark\n\nIt was a dark and stormy night on the coast, he said\n'), 'a\n\nYesterday it was a dark and stormy night on the coast\n'), null); // a longer passage
	assert.equal(checkTail(own('\nWe are moving on Friday\n'), 'a\n\nWe are moving on Monday\n'), null); // a line that was corrected
	const u = 'https://x.org/a.png', file = `${pictureName(u)}.png`;
	assert.equal(checkTail(own(`\n![[${file}|300]]\n`), `a\n\n![](${u})\n`), null); // the same picture
	assert.equal(checkTail(own('\n> b\n'), 'a\n\n> c\n\n> b\n'), null);
});

// ---- which file is whose

test('faults: one title for many articles and own files: nothing is overwritten, every article gets one note', async () => {
	for (const insensitive of [false, true]) {
		const d = await desk([article(7), article(71), article(8, { title: 't' }), article(9, { title: 'T?' })], {}, insensitive), mine: [string, string][] = [[P, 'my own note'], [`${api.folder}/T (${K}).md`, 'also mine\n' + idLine(7)]];
		for (const [p, t] of mine) d.v.put(p, t);
		assert.match(await d.sync(), / 4 new/); for (const [p, t] of mine) assert.equal(text(d, p), t);
		const all = d.v.notes().map((p: string) => [p, text(d, p)]), n = d.v.log.length; assert.equal(all.length, 6); assert.equal(new Set(Object.values(d.rec).map((r: any) => r.path.toLowerCase())).size, 4);
		assert.match(await d.sync(), / 0 new, 0 updated/); assert.equal(d.v.log.length, n);
		await d.change({ synced: {} }); await d.open(); assert.match(await d.sync(), / 0 new, 0 updated/); assert.deepEqual(d.v.notes().map((p: string) => [p, text(d, p)]), all); // the records are lost
		for (const a of d.articles) { a.n++; a.html = `new text ${a.id}.`; } await d.sync();
		for (const a of d.articles) { const t = text(d, d.rec[api.key(a.id)].path); assert.ok(t.includes(`new text ${a.id}.`) && t.includes(a.url + '"'), t); }
	}
});

test('faults: the number of one article is the beginning of another one\'s', async () => {
	const d = await desk([article(71, { title: 'Long' })]); await d.sync(); const t = text(d, `${api.folder}/Long.md`); await d.change({ synced: {} });
	d.articles.unshift(article(7, { title: 'Long', url: 'https://e.com/71' })); await d.sync(); assert.equal(text(d, `${api.folder}/Long.md`), t); assert.equal(d.rec[api.key(71)].path, `${api.folder}/Long.md`); assert.equal(d.v.notes().length, 2);
});

test('faults: notes renamed or moved, folders too, with Obsidian open or closed', async () => {
	for (const closed of [false, true]) for (const win of [false, true]) {
		const d = await desk([article(7), article(8, { title: 'U' })]); await d.sync(); if (win) for (const p of d.v.notes()) d.v.put(p, text(d, p).replace(/\n/g, '\r\n'));
		if (closed) { d.v.put('Mine/x.md', text(d)); d.v.all.delete(P); d.v.put('Mine/y.md', text(d, `${api.folder}/U.md`)); d.v.all.delete(`${api.folder}/U.md`); await d.open(); }
		else { await d.v.rename(d.v.file(P), `${api.folder}/x.md`); await d.v.rename(d.v.file(`${api.folder}/U.md`), `${api.folder}/y.md`); assert.equal(d.rec[K].path, `${api.folder}/x.md`); await d.v.rename(d.v.file(api.folder), 'Mine'); assert.equal(d.rec[K].path, 'Mine/x.md'); }
		grow(d, 'two'); assert.match(await d.sync(), / 0 new, 1 updated/); assert.deepEqual(d.v.notes(), ['Mine/x.md', 'Mine/y.md']); assert.match(text(d, 'Mine/x.md'), /two/);
	}
});

test('faults: a folder whose name begins like the notes\' folder is renamed or deleted', async () => {
	const d = await desk([article(7)], { folder: 'Reading list' }); await d.sync(); d.v.put('Reading/a.md', 'a'); d.v.put('Reading lis/b.md', 'b');
	await d.v.rename(d.v.file('Reading'), 'Books'); assert.equal(d.rec[K].path, 'Reading list/T.md');
	await d.v.delete(d.v.file('Reading lis')); assert.equal(d.rec[K].path, 'Reading list/T.md');
});

test('faults: a deleted note is not created again; a file that took its place is left alone', async () => {
	for (const closed of [false, true]) for (const updateMode of ['update', 'create-once']) {
		const d = await desk([article(7)], { updateMode }); await d.sync(); if (closed) { d.v.all.delete(P); await d.open(); } else await d.v.delete(d.v.file(P));
		grow(d, 'two'); await d.sync(); assert.deepEqual(d.v.notes(), []);
		d.v.put(P, 'my essay'); for (let i = 0; i < 2; i++) { grow(d, 'three' + i); await d.sync(); assert.equal(text(d), 'my essay'); } assert.equal(d.v.notes().length, 1);
	}
	const d = await desk([article(7)]); await d.sync(); d.v.put(P, 'my essay'); await d.open(); // deleted and replaced while Obsidian was closed
	grow(d, 'two'); await d.sync(); assert.equal(text(d), 'my essay'); assert.match(await d.sync({ id: 7, path: P }), /does not belong/); assert.equal(text(d), 'my essay');
});

test('faults: "Discard my edits" changes only this article\'s note, and its text is not lost', async () => {
	const d = await desk([article(7), article(8, { title: 'U' })]); await d.sync(); const essay = `---\n${idLine(7)}\n---\nmy essay`; d.v.put('Essay.md', essay); d.v.put('Foreign.md', 'x ' + idLine(7));
	for (const p of ['Essay.md', 'Foreign.md', `${api.folder}/U.md`]) { const t = text(d, p); assert.match(await d.sync({ id: 7, path: p }), /does not belong/); assert.equal(text(d, p), t); }
	d.inside(P, 'edit'); const mine = text(d); grow(d, ''); assert.match(await d.sync({ id: 7, path: P }), /could be lost/); assert.equal(text(d), mine);
	grow(d, 'two'); assert.match(await d.sync({ id: 7, path: P }), / 1 updated/); assert.match(text(d), /two/); assert.doesNotMatch(text(d), /edit/);
	d.inside(P, 'edit'); d.v.put(P, text(d).replace(/\n/g, '\r\n')); await d.change({ synced: {} }); grow(d, 'three'); assert.match(await d.sync({ id: 7, path: P }), / 1 updated/); assert.match(text(d), /three/); // Windows line endings, no record
});

test('faults: "Keep my note" never changes a note, also after the records were lost', async () => {
	const d = await desk([article(7)], { updateMode: 'create-once' }); await d.sync(); const t = text(d);
	for (const lost of [false, true, false]) { if (lost) { await d.change({ synced: {} }); await d.open(); } grow(d, 'two' + lost); await d.sync(); assert.equal(text(d), t); }
	const e = await desk([article(7, { quotes: [['one', '']] })], { updateMode: 'create-once', noteTemplateFile: 'tpl' }); e.v.put('tpl.md', FM + '{{synced_date}} {{content}}\n\n{{annotations}}{{highlights}}\n'); await e.sync(); e.v.put(P, text(e).replace(/\d{4}-\d\d-\d\d/, '2020-01-02')); const u = text(e);
	for (let i = 0; i < 2; i++) { await e.change({ synced: {} }); await e.sync(); assert.equal(text(e), u); e.articles[0]!.quotes.push(['two', '']); }
});

// ---- the plugin's own records

test('faults: records of an old version: two for one path, without a hash', async () => {
	const d = await desk([article(7), article(8)]); await d.sync(); const s = JSON.parse(d.app.stored); s.synced[api.key(8)].path = P; d.v.all.delete(`${api.folder}/T (${api.key(8)}).md`); d.app.stored = JSON.stringify(s); await d.open();
	assert.equal(Object.values(d.rec).filter((r: any) => r.path === P).length, 1); const t = text(d); grow(d, 'eight', 1); await d.sync(); assert.equal(text(d), t);
});

test('faults: two records that find the same note after it was moved: it belongs to its article', async () => {
	const d = await desk([article(7)]); await d.sync(); const rec = { ...d.rec[K] };
	d.articles.unshift(article(5, { title: 'Other' })); d.rec[api.key(5)] = { ...rec, created: undefined, hash: 'x', signature: 'x' }; d.rec[K] = { ...rec, path: '' }; await d.sync();
	assert.equal(d.rec[K].path, P); assert.notEqual(d.rec[api.key(5)].path, P);
});

test('faults: the records are saved after a sync, also after one that failed', async () => {
	const d = await desk([article(7)]); await d.sync(); assert.equal(JSON.parse(d.app.stored).synced[K].path, P);
	d.articles.push(article(8, { title: 'U' })); await d.sync(); await d.open(); assert.ok(d.rec[api.key(8)].path);
});

test('faults: records from another device arrive during a sync', async () => {
	const d = await desk([article(7), article(8, { title: 'U' })]); await d.sync(); const old = d.app.stored; grow(d, 'two');
	const create = d.v.process.bind(d.v); d.v.process = async (...a: any[]) => { const r = await create(...a); setTimeout(() => { d.app.stored = old; void d.plugin.onExternalSettingsChange(); }, 0); return r; };
	await d.sync(); const sig = JSON.stringify(d.rec[K]); await new Promise((r) => setTimeout(r, 5)); d.v.process = create;
	assert.notEqual(sig, JSON.stringify(JSON.parse(old).synced[K]));
	// in the middle: the second article is slow, the first one is done
	const e = await desk([article(7), article(8, { title: 'U' })]); await e.sync(); const before = e.app.stored; grow(e, 'two', 0); grow(e, 'two', 1); let n = 0;
	const p = e.v.process.bind(e.v); e.v.process = async (...a: any[]) => { if (++n === 2) { e.app.stored = before; await e.plugin.onExternalSettingsChange(); } return p(...a); };
	await e.sync(); assert.equal(e.rec[K].hash, hashText(text(e)));
});

test('faults: two syncs at once write each note once; a sync stops when the plugin is switched off', async () => {
	const d = await desk([article(7), article(8, { title: 'U' }), article(9, { title: 'V' })]); await Promise.all([d.sync(), d.sync(), d.plugin.sync(true)]); assert.equal(d.v.log.length, 3); assert.equal(d.calls.filter((u) => /entries\.json|stream\/contents|\/search/.test(u)).length, 1);
	const e = await desk([article(7), article(8, { title: 'U' }), article(9, { title: 'V' })]), create = e.v.create.bind(e.v); e.v.create = async (...a: any[]) => { const r = await create(...a); e.plugin.onunload(); return r; };
	await e.sync(); assert.equal(e.v.notes().length, 1); e.v.create = create; await e.open(); await e.sync(); assert.equal(e.v.notes().length, 3);
});

test('faults: "Check everything again" leaves edited notes as they are, and updates the others', async () => {
	const d = await desk([article(7), article(8, { title: 'U' })]); await d.sync(); d.inside(P, 'edit'); const mine = text(d); d.below(`${api.folder}/U.md`, '\nbelow\n');
	await d.plugin.startOver(); grow(d, 'two', 0); grow(d, 'two', 1); await d.sync(); assert.equal(text(d), mine); assert.match(text(d, `${api.folder}/U.md`), /two[^]*below/);
});

// ---- the server

test('faults: one article that fails does not stop the others', async () => {
	const d = await desk([article(7), article(8, { title: 'U' })]); await d.sync(); grow(d, 'two', 0); grow(d, 'two', 1); const p = d.v.process.bind(d.v); let n = 0; d.v.process = async (...a: any[]) => { if (!n++) throw new Error('disk'); return p(...a); };
	assert.match(await d.sync(), / 1 updated.* 1 failed/); assert.match(text(d, `${api.folder}/U.md`), /two/); await d.sync(); assert.match(text(d), /two/);
});

test('faults: the server no longer has the text of an article: it stays in the note', async () => {
	const d = await desk([article(7, { html: 'the only copy' })]); await d.sync(); d.below(P, '\nmine\n'); grow(d, ''); d.articles[0]!.title = 'New'; await d.sync(); assert.match(text(d), /the only copy[^]*mine/);
});

test('faults: many pages, a login that expires between them, an error or an odd answer on a later page', async () => {
	const many = Array.from({ length: 450 }, (_, i) => article(i + 1, { title: 'N' + i }));
	const d = await desk(many); let n = 0; const list = (q: any) => /entries\.json|stream\/contents|\/search/.test(q.url);
	d.before = (q) => { if (list(q) && ++n === 2) (api as any).token = 't2'; }; if ('token' in api.settings) (api as any).token = 't1';
	if (!('token' in api.settings)) { assert.match(await d.sync(), / 450 new/); assert.equal(d.v.notes().length, 450); } (api as any).token = 't1';
	for (const bad of [{ status: 500, json: {} }, { status: 200, text: '<html>login</html>' }, { status: 200, json: { status: 'maintenance' } }, { status: 200, text: '' }]) {
		const e = await desk(many), m: string[] = []; n = 0; e.before = (q) => (list(q) && ++n === 2 ? bad : undefined); m.push(await e.sync()); assert.doesNotMatch(m[0]!, / new/, JSON.stringify(bad)); assert.equal(e.v.notes().length, 0);
		e.before = null; assert.match(await e.sync(), / 450 new/); assert.equal(new Set(Object.values(e.rec).map((r: any) => r.path)).size, 450);
	}
});

// ---- settings

test('faults: the template note is missing or empty: nothing is written; a changed template reaches the notes', async () => {
	const d = await desk([article(7)], { noteTemplateFile: 'tpl' }); d.v.put('tpl.md', FM + 'A {{title}}\n\n{{content}}\n'); await d.sync(); d.below(P, '\nmine\n'); const t = text(d);
	for (const x of [null, ' \n']) { if (x === null) d.v.all.delete('tpl.md'); else d.v.put('tpl.md', x); grow(d, 'two'); assert.match(await d.sync(), /missing or empty/); assert.equal(text(d), t); }
	d.v.put('tpl.md', FM + 'B {{title}}\n\n{{content}}\n'); await d.sync(); assert.match(text(d), /B T\n\ntwo\n\nmine\n$/);
	d.v.put('tpl.md', FM + 'C {{title}}\n\n{{content}}\n'); await d.sync(); assert.match(text(d), /C T\n\ntwo\n\nmine\n$/);
});

test('faults: signs with a meaning in templates are plain text in an article', () => {
	const v = { title: '$& $1 {{content}} $$', content: '{{title}} $`' };
	assert.equal(renderTemplate('{{title}}|{{content}}', v), v.title + '|' + v.content);
	assert.equal(noteText({ c: 'a\n\n\n\nb\n```\nx\n\n\n\ny\n```\n' }, '{{c}}'), 'a\n\nb\n```\nx\n\n\n\ny\n```\n');
	for (const t of ['a\nb', 'C:\\new "x"', '\ttab', 'end\\']) { assert.equal(JSON.parse(yamlString(t)), t); assert.doesNotMatch(yamlString(t), /\n/); }
});

test('faults: dates do not depend on the time zone of the device', () => {
	const tz = process.env.TZ; try { for (const z of ['Pacific/Kiritimati', 'America/Los_Angeles']) { process.env.TZ = z; for (const h of ['01', '23']) assert.equal(isoDate(`2026-12-01T${h}:30:00+0000`), '2026-12-01'); } } finally { if (tz === undefined) delete process.env.TZ; else process.env.TZ = tz; }
});

test('faults: names every system accepts, also for very long and unusual titles', async () => {
	for (const t of ['a*b"c<d>e|f', 'x'.repeat(300), '汉'.repeat(200), 'é'.repeat(119) + '😀😀', 'a'.repeat(119) + '😀😀', 'con', 'LPT1', 'Apple Inc.', 'why? ', '..', 'tab\there\u0007', '.env', '\u202eעברית', '😀']) {
		const s = sanitizeFileName(t); assert.doesNotMatch(s, /[\\/:*?"<>|#^[\]\p{Cc}]|^[. ]|[. ]$/u, t); assert.ok(s.length > 0 && Buffer.byteLength(s) <= 200 && (s as any).isWellFormed(), t); assert.doesNotMatch(s, /^(con|lpt1)$/i);
	}
	assert.equal(sanitizeFileName('e\u0301'), '\u00e9');
	const long = '汉'.repeat(200), d = await desk([7, 71, 8].map((i) => article(i, { title: long }))); for (const p of [1, 2]) d.v.put(`${api.folder}/own${p}.md`, 'x'); assert.match(await d.sync(), / 3 new/); assert.equal(d.v.notes().length, 5);
});

test('faults: tags and labels make no folders of their own, folders that differ in capitals are one on macOS and Windows', async () => {
	const tpl = f ? '{{first_label}}' : '{{first_tag}}', d = await desk([article(7, { tags: ['a:b'] }), article(8, { tags: ['../x'] })], { folder: `${api.folder}/${tpl}` }); await d.sync();
	for (const p of d.v.notes()) assert.match(p, /^W\/[^/:]+\/T\.md$/);
	const e = await desk([article(7)], { folder: 'reading/LIST' }, true); e.v.put('Reading/List/x.md', 'x'); await e.sync(); assert.equal(e.rec[K].path, 'Reading/List/T.md');
});

// ---- pictures

const A = 'https://x.org/a.png', B = 'https://x.org/b.png', img = (u: string) => `<img src="${u}">`, bytes = (s: string) => new TextEncoder().encode(s.padEnd(200)).buffer as ArrayBuffer;
const due = (d: Desk) => { for (const r of Object.values(d.rec) as any[]) if (r.pics) r.pics = [0, 0]; };

test('faults: pictures: own files, code and properties are not touched', () => {
	const mine = `harbour-pic${'0'.repeat(14)}.png`; assert.equal(pictureCode(mine), null);
	const a = pictureName(A) + '.png', b = pictureName(B) + '.png'; assert.notEqual(pictureCode(a), pictureCode(b)); assert.equal(pictureCode(a)?.length, 14);
	assert.notEqual(hashText(`x ![[${a}|300]]`), hashText(`x ![[${a}]]`)); assert.notEqual(hashText(`x ![[${a}|caption]]`), hashText(`x ![[${a}|other]]`));
	const urls = (t: string) => findPictures(t).map((p) => p.url);
	assert.deepEqual(urls(`---\ncover: "![](${A})"\n---\n![](${B})`), [B]); assert.deepEqual(urls('```\n![](' + A + ')\n\n![](' + A + ')\n```\n![](' + B + ')'), [B]); assert.deepEqual(urls('![](https://x.org/a\\)b.png)'), ['https://x.org/a)b.png']);
	assert.equal(sameEitherWay(`![](${a})`), sameEitherWay(`![](${A})`));
	const long = pictureName(`https://x.org/${'very-long-name-'.repeat(20)}.png`) + '.png'; assert.ok(long.length < 70); assert.equal(hashText(`![](Files/${long})`), hashText(`![](${long})`));
});

test('faults: pictures: huge ones, other content, login pages and failing ones', async () => {
	const files = new Map<string, string>(), web: Record<string, ArrayBuffer | Error> = { [A]: PNG, [B]: new Error('down'), 'https://x.org/huge.png': (() => { const b = new Uint8Array(26 * 1024 * 1024); b.set(new Uint8Array(PNG)); return b.buffer; })(), 'https://x.org/text.png': bytes('plain words'), 'https://login.org/c.png': bytes('<!doctype html><html>'), 'https://x.org/disk.png': PNG, 'https://x.org/z.png': PNG };
	const saver = () => new PictureSaver({ find: (c) => files.get(c) ?? null, load: async (u) => { const x = web[u] as ArrayBuffer | Error; if (x instanceof Error) throw x; return x; }, save: async (n) => { if (n.startsWith('disk')) throw new Error('disk'); files.set(pictureCode(n) as string, n); return n; } });
	const t = ['https://x.org/disk.png', ...Object.keys(web)].map((u) => `![](${u})`).join('\n'), s = saver(), out = await s.localize(t, 'n.md');
	assert.deepEqual([...files.values()].map((n) => n.replace(/-pic.*/, '')).sort(), ['a', 'z']); for (const u of Object.keys(web)) assert.equal(out.includes(`](${u})`), u !== A && u !== 'https://x.org/z.png', u);
	const login = saver(); await login.localize('![](https://login.org/c.png)', 'n.md'); assert.equal(login.pending()?.[0], 1); // tried again later
	assert.equal(pictureType(bytes('plain words')), null); const now = Date.now(); assert.deepEqual([isDue([1, now + 1e9], now), isDue([1, now], now), isDue([5, 0], now), isDue(undefined)], [true, false, false, false]);
});

test('faults: pictures: loaded once, never over a file that is there; own text and edits meanwhile', async () => {
	for (const updateMode of ['update', 'create-once']) {
		const d = await desk([article(7, { html: `one ${img(A)}` })], { savePictures: true, updateMode }); d.web[A] = 'down'; await d.sync(); assert.match(text(d), /\(https:\/\/x\.org\/a\.png\)/); d.below(P, '\n![](https://x.org/a.png) mine\n');
		d.web[A] = PNG; due(d); let typed = false; d.before = (q) => { if (q.url === A && !typed) { typed = true; d.below(P, '\ntyped\n'); } }; await d.sync(); assert.match(text(d), /mine\n\ntyped\n$/); due(d); await d.sync();
		assert.match(text(d), /one !\[p\]\(a-pic\w{14}\.png\)\s+!\[\]\(https:\/\/x\.org\/a\.png\) mine\n\ntyped\n$/);
		const e = await desk([article(7, { html: img(A) })], { savePictures: true, updateMode }); e.web[A] = 'down'; await e.sync(); e.inside(P, 'edit'); const mine = text(e); e.web[A] = PNG; due(e); await e.sync(); assert.equal(text(e), mine);
	}
	const d = await desk([article(7, { html: img(A) }), article(8, { title: 'U', html: img(A) })], { savePictures: true }); d.web[A] = PNG; const name = `${pictureName(A)}.png`;
	d.before = (q) => { if (q.url === A) { d.v.put(`${api.folder}/${name}`, 'from the other device'); d.before = null; } }; await d.sync();
	assert.equal(d.v.text(`${api.folder}/${name}`), 'from the other device'); assert.equal(d.calls.filter((u) => u === A).length, 1); for (const p of d.v.notes()) assert.ok(text(d, p).includes(`](${name})`));
	d.articles.push(article(9, { title: 'V', html: img(B) }), article(10, { title: 'X', html: img(B) })); d.web[B] = PNG; await d.sync(); assert.equal(d.calls.filter((u) => u === B).length, 1); assert.ok(text(d, `${api.folder}/X.md`).includes('b-pic'));
});

test('faults: pictures: the note is renamed while they are loaded', async () => {
	const d = await desk([article(7, { html: `one ${img(A)}` })], { savePictures: true }); d.web[A] = PNG; d.before = async (q) => { if (q.url === A && d.v.file(P)) await d.v.rename(d.v.file(P), 'Mine.md'); };
	await d.sync(); assert.deepEqual(d.v.notes(), ['Mine.md']); assert.equal(d.rec[K].path, 'Mine.md'); due(d); await d.sync(); assert.match(text(d, 'Mine.md'), /a-pic/); grow(d, 'two'); await d.sync(); assert.match(text(d, 'Mine.md'), /two/);
	const e = await desk([article(7, { html: img(A) })], { savePictures: true }); e.web[A] = 'down'; e.before = async (q) => { if (q.url === A && e.v.file(P)) await e.v.rename(e.v.file(P), 'Mine.md'); }; await e.sync(); assert.equal(e.rec[K].path, 'Mine.md');
});

test('faults: pictures: a newer record from another device that arrives while a late picture is loaded', async () => {
	const d = await desk([article(7, { html: img(A) })], { savePictures: true }); d.web[A] = 'down'; await d.sync(); d.web[A] = PNG; due(d); d.articles.length = 0; const other = { ...d.rec[K], signature: 'from the other device' };
	d.before = (q) => { if (q.url === A) d.rec[K] = other; }; await d.sync(); assert.equal(d.rec[K], other);
});
