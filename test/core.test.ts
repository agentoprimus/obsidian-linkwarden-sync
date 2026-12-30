// Tests for the Obsidian-independent core. Unit tests always run; the live test runs against a local
// Linkwarden when LW_URL and LW_TOKEN are set (see test/README.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { linkVariables, noteFileName, noteText, highlightsMarkdown } from '../src/core/note';
import { LinkwardenClient, LinkwardenError } from '../src/core/api';
import { syncLinks, passesFilters, parseList, signature, linkFolder, ownsNote, type SyncSettings, type SyncedRecord } from '../src/core/sync';
import { hashText, sanitizeFileName } from '../src/core/text';
import type { HttpFn, LinkwardenHighlight, LinkwardenLink } from '../src/core/types';

const md = (h: string) => h.replace(/<[^>]+>/g, '').trim();

const link = (o: Partial<LinkwardenLink> = {}): LinkwardenLink => ({
	id: 5, name: 'A: "quoted" title', url: 'https://www.example.com/post', description: 'why I saved it', type: 'url',
	collectionId: 1, collection: { id: 1, name: 'Reading', parentId: null }, tags: [{ id: 1, name: 'deep work' }],
	createdAt: '2026-12-01T10:00:00.000Z', updatedAt: '2026-12-01T10:00:00.000Z', readable: 'archives/1/5_readability.json', ...o,
});
const hl = (o: Partial<LinkwardenHighlight> = {}): LinkwardenHighlight => ({
	id: 1, color: 'yellow', text: 'second', comment: null, startOffset: 20, endOffset: 26,
	createdAt: '2026-12-02T00:00:00.000Z', updatedAt: '2026-12-02T00:00:00.000Z', ...o,
});

test('variables: title, domain, collection, tags, link', () => {
	const v = linkVariables(link(), [], 'https://lw.example', md, 'lw/');
	assert.equal(v.title, 'A: "quoted" title');
	assert.equal(JSON.parse(v.title_yaml), 'A: "quoted" title');
	assert.equal(v.domain, 'example.com');
	assert.equal(v.collection, 'Reading');
	assert.equal(v.tags, '#lw/deep-work');
	assert.equal(v.linkwarden_link, 'https://lw.example/links/5');
	assert.equal(v.created_date, '2026-12-01');
});

test('untitled link falls back to URL', () => {
	assert.equal(linkVariables(link({ name: '' }), [], '', md).title, 'https://www.example.com/post');
});

test('highlights: ordered by position, comments under the quote', () => {
	const out = highlightsMarkdown([hl(), hl({ id: 2, text: 'first\nline', startOffset: 3, comment: 'my thought' })]);
	assert.equal(out, '> first\n> line\n\nmy thought\n\n> second');
});

test('note text and file name', () => {
	const v = linkVariables(link(), [hl()], 'https://lw', md, '', '<p>Body</p>');
	assert.equal(noteFileName(v, ''), 'A quoted title.md');
	const t = noteText(v, '');
	assert.match(t, /linkwarden_id: 5/);
	assert.match(t, /> second/);
	assert.match(t, /Body/);
	assert.doesNotMatch(t, /\n\n\n/);
});

test('filters: collections, include and exclude tags', () => {
	const l = link();
	assert.equal(passesFilters(l, { collections: parseList('reading') }), true);
	assert.equal(passesFilters(l, { collections: parseList('other') }), false);
	assert.equal(passesFilters(l, { includeTags: parseList('Deep Work') }), true);
	assert.equal(passesFilters(l, { includeTags: parseList('x'), excludeTags: [] }), false);
	assert.equal(passesFilters(l, { includeTags: parseList('deep work'), excludeTags: parseList('deep work') }), false);
});

test('signature changes when a highlight is added or edited', () => {
	const a = signature(link(), []);
	const b = signature(link(), [hl()]);
	const c = signature(link(), [hl({ updatedAt: '2026-12-03T00:00:00.000Z' })]);
	assert.notEqual(a, b); assert.notEqual(b, c);
});

test('folder template', () => {
	assert.equal(linkFolder('Linkwarden/{{collection}}', { collection: 'A/B' }), 'Linkwarden/A B');
	assert.equal(linkFolder('Linkwarden/{{first_tag}}', { first_tag: '' }), 'Linkwarden');
});

function memVault() {
	const files = new Map<string, string>();
	const folders = new Set<string>();
	return { files, folders, port: {
		ensureFolder: async (p: string) => { folders.add(p); return p; },
		exists: async (p: string) => files.has(p),
		isNote: (p: string) => files.has(p),
		create: async (p: string, t: string) => { if (files.has(p)) throw new Error('File already exists.'); files.set(p, t); },
		replace: async (p: string, t: string, h: string) => { if (hashText(files.get(p) ?? '') !== h) return false; files.set(p, t); return true; },
		read: async (p: string) => files.get(p) ?? '',
	} };
}

const base: SyncSettings = { folder: 'LW', onlyWithHighlights: false, includeContent: true, updateMode: 'update', fileNameTemplate: '', noteTemplate: '', tagPrefix: '' };

test('sync: create, skip unchanged, update on new highlight, keep-my-note, name clash', async () => {
	const v = memVault();
	const synced: Record<string, SyncedRecord> = {};
	let hs: LinkwardenHighlight[] = [];
	const src = { highlights: async () => hs, readableHtml: async () => '<p>Text</p>' };
	let r = await syncLinks([link()], base, synced, v.port, src, 'https://lw', md);
	assert.deepEqual([r.created, r.updated, r.skipped], [1, 0, 0]);
	assert.match(v.files.get('LW/A quoted title.md')!, /Text/);
	r = await syncLinks([link()], base, synced, v.port, src, 'https://lw', md);
	assert.deepEqual([r.created, r.updated, r.skipped], [0, 0, 1]);
	hs = [hl()];
	r = await syncLinks([link()], base, synced, v.port, src, 'https://lw', md);
	assert.deepEqual([r.created, r.updated], [0, 1]);
	assert.match(v.files.get('LW/A quoted title.md')!, /> second/);
	hs = [hl(), hl({ id: 9 })];
	r = await syncLinks([link()], { ...base, updateMode: 'create-once' }, synced, v.port, src, 'https://lw', md);
	assert.equal(r.updated, 0);
	r = await syncLinks([link({ id: 6 })], base, synced, v.port, src, 'https://lw', md);
	assert.ok(v.files.has('LW/A quoted title (6).md'));
});

test('sync: only links with highlights; errors are collected per link', async () => {
	const v = memVault();
	const src = { highlights: async (id: number) => { if (id === 2) throw new Error('boom'); return id === 1 ? [hl()] : []; }, readableHtml: async () => '' };
	const r = await syncLinks([link({ id: 1, name: 'one' }), link({ id: 2, name: 'two' }), link({ id: 3, name: 'three' })], { ...base, onlyWithHighlights: true }, {}, v.port, src, '', md);
	assert.deepEqual([r.created, r.skipped, r.errors.length], [1, 1, 1]);
});

test('client: follows nextCursor and reports a bad token clearly', async () => {
	const calls: string[] = [];
	const http: HttpFn = async (req) => {
		calls.push(req.url);
		if (req.headers?.Authorization !== 'Bearer good') return { status: 401, json: { response: 'Email not verified.' } };
		const cursor = new URL(req.url).searchParams.get('cursor');
		return { status: 200, json: { data: cursor ? { links: [link({ id: 2 })], nextCursor: null } : { links: [link({ id: 1 })], nextCursor: 1 } } };
	};
	const links = await new LinkwardenClient(http, 'https://lw', 'good').listLinks();
	assert.deepEqual(links.map((l) => l.id), [1, 2]);
	assert.match(calls[1], /cursor=1/);
	await assert.rejects(new LinkwardenClient(http, 'https://lw', 'bad').listLinks(), /access token \("Email not verified\."\)/);
	await assert.rejects(new LinkwardenClient(http, '', '').listLinks(), /Fill in/);
});

test('sync: never overwrites unknown files; adopts its own notes after Forget; respects deleted notes', async () => {
	const v = memVault();
	const src = { highlights: async () => [], readableHtml: async () => '' };
	v.files.set('LW/A quoted title.md', 'my own unrelated note');
	v.files.set('LW/A quoted title (5).md', 'another unrelated note');
	const synced: Record<string, SyncedRecord> = {};
	let r = await syncLinks([link()], base, synced, v.port, src, 'https://lw', md);
	assert.equal(r.created, 1);
	assert.equal(v.files.get('LW/A quoted title.md'), 'my own unrelated note');
	assert.equal(v.files.get('LW/A quoted title (5).md'), 'another unrelated note');
	assert.ok(v.files.get('LW/A quoted title (5-2).md')?.includes('linkwarden_id: 5'));
	// Forget, then sync again: the plugin's own note is reused, nothing duplicated
	for (const k of Object.keys(synced)) delete synced[k];
	r = await syncLinks([link({ updatedAt: '2026-12-05T00:00:00.000Z' })], base, synced, v.port, src, 'https://lw', md);
	assert.deepEqual([r.created, r.updated, r.skipped], [0, 0, 1]);
	assert.equal(synced['5'].path, 'LW/A quoted title (5-2).md');
	assert.equal(v.files.size, 3);
	// moved + renamed note is found by its linkwarden_id after Forget
	const text = v.files.get('LW/A quoted title (5-2).md')!; v.files.delete('LW/A quoted title (5-2).md'); v.files.set('Elsewhere/Mine.md', text);
	for (const k of Object.keys(synced)) delete synced[k];
	const port2 = { ...v.port, findNote: (id: number) => [...v.files.entries()].find(([, t]) => t.includes(`linkwarden_id: ${id}`))?.[0] ?? null };
	r = await syncLinks([link({ updatedAt: '2026-12-05T12:00:00.000Z' })], base, synced, port2, src, 'https://lw', md);
	assert.deepEqual([r.created, r.updated, r.skipped], [0, 0, 1]);
	assert.equal(synced['5'].path, 'Elsewhere/Mine.md');
	assert.equal(v.files.size, 3);
	// the user deleted the note: not recreated
	synced['5'].path = '';
	r = await syncLinks([link({ updatedAt: '2026-12-06T00:00:00.000Z' })], base, synced, v.port, src, 'https://lw', md);
	assert.deepEqual([r.created, r.updated, r.skipped], [0, 0, 1]);
});

test('sync: a template or content setting change updates notes; no archive request without a readable archive', async () => {
	const v = memVault();
	let archiveCalls = 0;
	const src = { highlights: async () => [], readableHtml: async () => { archiveCalls++; return '<p>Body</p>'; } };
	const synced: Record<string, SyncedRecord> = {};
	await syncLinks([link({ readable: null })], { ...base, includeContent: false }, synced, v.port, src, 'https://lw', md);
	let r = await syncLinks([link({ readable: null })], { ...base, includeContent: false }, synced, v.port, src, 'https://lw', md);
	assert.equal(r.skipped, 1);
	r = await syncLinks([link({ readable: null })], { ...base, includeContent: true }, synced, v.port, src, 'https://lw', md);
	assert.deepEqual([r.updated, r.skipped], [0, 1]); // same text: no needless write
	assert.equal(archiveCalls, 0);
	r = await syncLinks([link()], { ...base, includeContent: true, noteTemplate: '{{title}}\n{{content}}' }, synced, v.port, src, 'https://lw', md);
	assert.equal(r.updated, 1);
	assert.equal(archiveCalls, 1);
});

test('sync: checkpoint saves every 25 written notes', async () => {
	const v = memVault();
	let saves = 0;
	const src = { highlights: async () => [], readableHtml: async () => '' };
	const links = Array.from({ length: 60 }, (_, i) => link({ id: i + 1, name: 'n' + i }));
	await syncLinks(links, base, {}, v.port, src, '', md, undefined, async () => { saves++; });
	assert.equal(saves, 2);
});

// --- 0.2.0: never lose what the user wrote ---
const P = 'LW/A quoted title.md';
const src0 = (o: { hs?: LinkwardenHighlight[]; html?: string | Error } = {}) => ({
	highlights: async () => o.hs ?? [],
	readableHtml: async () => { if (o.html instanceof Error) throw o.html; return o.html ?? ''; },
});
const run = (v: ReturnType<typeof memVault>, synced: Record<string, SyncedRecord>, l: LinkwardenLink, s = base, src = src0(), port: object = {}) =>
	syncLinks([l], s, synced, { ...v.port, ...port }, src, 'https://lw', md);
const later = (o: Partial<LinkwardenLink> = {}) => link({ updatedAt: '2026-12-09T00:00:00.000Z', ...o });

test('an edited note is never overwritten, is reported once, and updates again after the user asks', async () => {
	const v = memVault(), synced: Record<string, SyncedRecord> = {};
	await run(v, synced, link());
	const mine = v.files.get(P)! + '\nmy thoughts';
	v.files.set(P, mine);
	let r = await run(v, synced, later());
	assert.deepEqual([r.updated, r.kept], [0, 1]);
	assert.equal(v.files.get(P), mine);
	r = await run(v, synced, later());
	assert.deepEqual([r.updated, r.kept, r.skipped], [0, 0, 1]);
	const discard = (l: LinkwardenLink, path: string, s = base) => syncLinks([l], s, synced, v.port, src0(), 'https://lw', md, undefined, undefined, undefined, path);
	r = await discard(later({ description: 'new' }), P, { ...base, updateMode: 'create-once', collections: ['other'] });
	assert.equal(r.updated, 1);
	assert.doesNotMatch(v.files.get(P)!, /my thoughts/);
	// never on a note that is not certainly this link's
	v.files.set('Essay.md', '---\nlinkwarden_id: 5\n---\nmy essay');
	assert.match((await discard(later(), 'Essay.md')).errors[0], /does not belong/);
	const other = await discard(later({ url: 'https://other.example/', createdAt: '2025-01-01T00:00:00.000Z' }), P);
	assert.match(other.errors[0], /does not belong/);
	assert.equal(v.files.get('Essay.md'), '---\nlinkwarden_id: 5\n---\nmy essay');
	// never when the article text would be lost
	await syncLinks([later()], base, synced, v.port, src0({ html: '<p>Only copy</p>' }), 'https://lw', md, undefined, undefined, undefined, P);
	v.files.set(P, v.files.get(P)! + ' edited');
	assert.match((await discard(later({ readable: 'unavailable' }), P)).errors[0], /could be lost/);
	assert.match(v.files.get(P)!, /Only copy[^]* edited/);
});

test('line-ending changes are not edits; an edit between reading and writing is respected', async () => {
	const v = memVault(), synced: Record<string, SyncedRecord> = {};
	await run(v, synced, link());
	v.files.set(P, v.files.get(P)!.replace(/\n/g, '\r\n'));
	assert.equal((await run(v, synced, later({ description: 'x' }))).updated, 1);
	const r = await run(v, synced, later({ description: 'y', updatedAt: '2026-12-10T00:00:00.000Z' }), base, src0(), { replace: async () => false });
	assert.deepEqual([r.updated, r.kept], [0, 1]);
});

test('records from 0.1.x (no hash): untouched notes keep updating, edited or unclear ones are left alone', async () => {
	const v = memVault(), synced: Record<string, SyncedRecord> = {};
	await run(v, synced, link());
	const old = { path: P, signature: synced['5'].signature };
	synced['5'] = { ...old };
	await run(v, synced, link());
	assert.ok(synced['5'].hash);
	assert.equal((await run(v, synced, later({ description: 'z' }))).updated, 1);
	const w = memVault(), s2: Record<string, SyncedRecord> = { 5: { ...old } };
	w.files.set(P, 'edited');
	assert.deepEqual(Object.values(await run(w, s2, link())).slice(0, 4), [0, 0, 1, 0]); // silent: nothing changed in Linkwarden
	assert.equal((await run(w, s2, later())).kept, 1);
	assert.equal(w.files.get(P), 'edited');
});

test('article text: a failed request or a missing archive never removes it, and it is retried', async () => {
	const v = memVault(), synced: Record<string, SyncedRecord> = {};
	await run(v, synced, link(), base, src0({ html: '<p>Long read</p>' }));
	let r = await run(v, synced, later(), base, src0({ html: new LinkwardenError('HTTP 500', 500) }));
	assert.equal(r.errors.length, 1);
	r = await run(v, synced, later({ readable: 'unavailable', description: 'gone' }), base, src0({ hs: [hl()] }));
	assert.equal(r.updated, 1);
	assert.match(v.files.get(P)!, /gone[^]*> second[^]*Long read/); // other changes arrive, the article stays
	r = await run(v, synced, later({ description: 'd' }), base, src0({ html: '<p>Long read</p>' }));
	assert.equal(r.updated, 1);
});

test('keep my note: article text that was not ready yet is added once, but not to an edited note', async () => {
	for (const edited of [false, true]) {
		const v = memVault(), synced: Record<string, SyncedRecord> = {}, s = { ...base, updateMode: 'create-once' as const };
		await run(v, synced, link({ readable: null }), s);
		if (edited) v.files.set(P, 'mine');
		await run(v, synced, later(), s, src0({ html: '<p>Long read</p>' }));
		if (edited) assert.equal(v.files.get(P), 'mine'); else assert.match(v.files.get(P)!, /Long read/);
		const before = v.files.get(P);
		await run(v, synced, link({ updatedAt: '2026-12-11T00:00:00.000Z', description: 'changed' }), s, src0({ html: '<p>Other</p>' }));
		assert.equal(v.files.get(P), before);
	}
});

test('another server: the same id is another link; the old note stays and a new one is created', async () => {
	const v = memVault(), synced: Record<string, SyncedRecord> = {};
	await run(v, synced, link());
	const old = v.files.get(P);
	const r = await run(v, synced, link({ name: 'Other', url: 'https://other.example/', createdAt: '2025-01-01T00:00:00.000Z' }));
	assert.equal(r.created, 1);
	assert.equal(v.files.get(P), old);
	assert.ok(v.files.has('LW/Other.md'));
});

test('note moved or deleted while Obsidian was closed: followed by id, never recreated', async () => {
	const v = memVault(), synced: Record<string, SyncedRecord> = {};
	await run(v, synced, link());
	const text = v.files.get(P)!; v.files.delete(P);
	let r = await run(v, synced, later());
	assert.deepEqual([r.created, v.files.size], [0, 0]);
	v.files.set('Else/Mine.md', text); synced['5'].path = '';
	r = await run(v, synced, later({ description: 'q' }), base, src0(), { findNote: () => 'Else/Mine.md' });
	assert.deepEqual([r.updated, synced['5'].path, v.files.size], [1, 'Else/Mine.md', 1]);
});

test('ownsNote looks only at the front matter and checks the url', () => {
	assert.equal(ownsNote('text\nlinkwarden_id: 5\n', 5, 'https://a/'), false);
	assert.equal(ownsNote('---\nurl: "https://a/"\nlinkwarden_id: 5\n---\n', 5, 'https://a/'), true);
	assert.equal(ownsNote('---\nurl: https://b/\nlinkwarden_id: 5\n---\n', 5, 'https://a/'), false);
	assert.equal(ownsNote('---\nlinkwarden_id: "5"\n---\n', 5, 'https://a/'), true);
});

test('removing the last highlight updates the note also with "only links with highlights"', async () => {
	const v = memVault(), synced: Record<string, SyncedRecord> = {}, s = { ...base, onlyWithHighlights: true };
	await run(v, synced, link(), s, src0({ hs: [hl()] }));
	assert.equal((await run(v, synced, link(), s)).updated, 1);
	assert.doesNotMatch(v.files.get(P)!, /> second/);
});

test('undone edits, dates in the template, switching servers back and forth', async () => {
	const v = memVault(), synced: Record<string, SyncedRecord> = {}, s = { ...base, noteTemplate: '---\nlinkwarden_id: {{id}}\nurl: {{url_yaml}}\n---\n{{synced_date}} {{description}}' };
	await run(v, synced, link(), s);
	const text = v.files.get(P)!;
	v.files.set(P, text + ' x');
	assert.equal((await run(v, synced, later({ description: 'b' }), s)).kept, 1);
	v.files.set(P, text);
	assert.equal((await run(v, synced, later({ description: 'b' }), s)).updated, 1);
	// record from 0.1.1, written on another day
	v.files.set(P, v.files.get(P)!.replace(/\d{4}-\d\d-\d\d/, '2026-01-02'));
	const s2: Record<string, SyncedRecord> = { 5: { path: P, signature: 'old' } };
	assert.deepEqual([(await run(v, s2, later({ description: 'b' }), s)).updated], [1]);
	const other = link({ url: 'https://other.example/', createdAt: '2025-01-01T00:00:00.000Z', name: 'Other' });
	const port = { findNote: (_: number, url: string) => [...v.files].find(([, t]) => t.includes(JSON.stringify(url)))?.[0] ?? null };
	await run(v, s2, other, s, src0(), port);
	await run(v, s2, later({ description: 'b' }), s, src0(), port);
	assert.deepEqual([...v.files.keys()].sort(), [P, 'LW/Other.md']);
});

test('several links in a row without an answer stop the sync; one bad link does not', async () => {
	const v = memVault();
	const bad = (e: Error) => ({ highlights: async () => { throw e; }, readableHtml: async () => '' });
	const many = [1, 2, 3, 4].map((id) => link({ id, name: 'n' + id }));
	await assert.rejects(syncLinks(many, base, {}, v.port, bad(new LinkwardenError('down')), '', md), /down/);
	const slow = { highlights: async () => [], readableHtml: async () => { throw new LinkwardenError('slow'); } };
	await assert.rejects(syncLinks(many, base, {}, v.port, slow, '', md), /slow/);
	const one = { highlights: async (id: number) => { if (id === 2) throw new LinkwardenError('reset'); return []; }, readableHtml: async () => '' };
	const r = await syncLinks(many, base, {}, v.port, one, '', md);
	assert.deepEqual([r.created, r.errors.length], [3, 1]);
	assert.equal((await run(v, {}, link(), base, bad(new LinkwardenError('x', 500)))).errors.length, 1);
	await assert.rejects(new LinkwardenClient(async () => ({ status: 200, json: null }), 'https://lw', 't').test(), /not like Linkwarden/);
});

test('file names: byte limit, no split emoji, Windows rules', () => {
	assert.ok(new TextEncoder().encode(sanitizeFileName('汉'.repeat(120))).length <= 200);
	assert.equal(sanitizeFileName('a'.repeat(119) + '😀😀').isWellFormed(), true);
	assert.equal(sanitizeFileName('Apple Inc.'), 'Apple Inc');
	assert.equal(sanitizeFileName('Aux'), 'Aux_');
	assert.equal(sanitizeFileName('../..'), 'Untitled');
	assert.equal(sanitizeFileName('e\u0301'), '\u00e9');
});

test('blank lines inside code blocks survive, gaps from empty variables do not', () => {
	assert.equal(noteText({ a: '', c: '```\nx\n\n\ny\n```' }, 'T\n\n{{a}}\n\n{{c}}\n'), 'T\n\n```\nx\n\n\ny\n```\n');
});

const LW_URL = process.env.LW_URL, LW_TOKEN = process.env.LW_TOKEN;
test('live: against a local Linkwarden', { skip: !(LW_URL && LW_TOKEN) }, async () => {
	const http: HttpFn = async (req) => {
		const res = await fetch(req.url, { method: req.method, headers: { ...(req.headers ?? {}), ...(req.contentType ? { 'content-type': req.contentType } : {}) }, body: req.body });
		const text = await res.text();
		let json: unknown = null; try { json = JSON.parse(text); } catch { /* not JSON */ }
		return { status: res.status, json, text };
	};
	const c = new LinkwardenClient(http, LW_URL!, LW_TOKEN!);
	const links = await c.listLinks();
	assert.ok(links.length > 0, 'test server has links');
	const v = memVault();
	const r = await syncLinks(links, { ...base, includeContent: true }, {}, v.port, c, LW_URL!, md);
	assert.equal(r.errors.length, 0, r.errors.join('; '));
	assert.equal(r.created, links.length);
	const withHl = [...v.files.values()].find((t) => t.includes('> '));
	assert.ok(withHl, 'a note contains a highlight');
	if (process.env.LW_EXPECT_CONTENT) assert.ok([...v.files.values()].some((t) => t.includes(process.env.LW_EXPECT_CONTENT!)), 'readable archive text in a note');
	console.log('live notes:', [...v.files.keys()].join(', '));
});

test('review 12-30: an odd answer is never taken for "no links" or "no highlights"', async () => {
	const c = new LinkwardenClient(async () => ({ status: 200, json: { status: 'maintenance' }, text: '' }), 'https://lw', 't');
	for (const f of [() => c.test(), () => c.listLinks(), () => c.highlights(1)]) await assert.rejects(f(), /not like Linkwarden/);
});

test('review 12-30: a deleted note gives up its path, and text without a record is not dropped', async () => {
	const v = memVault(), s: Record<string, SyncedRecord> = {};
	await syncLinks([later()], base, s, v.port, src0({ html: '<p>Only copy</p>' }), 'https://lw', md);
	const text = v.files.get(P)!;
	delete s['5'].text;
	const d = await syncLinks([later({ readable: 'unavailable' })], base, s, v.port, src0(), 'https://lw', md, undefined, undefined, undefined, P);
	assert.match(d.errors[0] ?? 'kept from the note', /could be lost|kept from the note/);
	assert.ok(v.files.get(P)!.includes('Only copy'), text);
	v.files.clear();
	const other = link({ id: 6, url: 'https://e.org/6', createdAt: '2026-01-01T00:00:00.000Z' });
	await syncLinks([other, later()], base, s, v.port, src0(), 'https://lw', md);
	assert.deepEqual([s['5'].path, s['6'].path, v.files.size], ['', P, 1]);
});
