// Tests for the Obsidian-independent core. Unit tests always run; the live test runs against a local
// Linkwarden when LW_URL and LW_TOKEN are set (see test/README.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import './faults';
import './faults-own';
import './unsaved';
import { checkTail, joinOwn, splitOwn } from '../src/core/own';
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

/** An edit inside our part of the note: right after the properties. */
const inside = (t: string, words: string) => t.replace(/\n---\n/, (m) => `${m}${words}\n`);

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
	const mine = inside(v.files.get(P)!, 'my thoughts');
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
	v.files.set(P, inside(v.files.get(P)!, 'edited'));
	assert.match((await discard(later({ readable: 'unavailable' }), P)).errors[0], /could be lost/);
	assert.match(v.files.get(P)!, /edited[^]*Only copy/);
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

// Pictures in the vault
import { findPictures, PictureSaver, pictureCode, pictureName, pictureType, sameEitherWay, samePictureLinks } from '../src/core/pictures';

const PNG = (() => { const b = new Uint8Array(200); b.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]); return b.buffer; })();
function picVault(web: Record<string, ArrayBuffer | null | 'down' | 'later'>) {
	const files = new Map<string, string>(), loads: string[] = [];
	return { files, loads, port: {
		find: (c: string) => files.get(c) ?? null,
		load: async (u: string) => { loads.push(u); const a = web[u]; if (a === 'down') throw new Error('down'); return a ?? null; },
		save: async (n: string) => { files.set(pictureCode(n) as string, n); return n; },
	} };
}
const urls = (t: string) => findPictures(t).map((p) => p.url);

test('pictures: which addresses are found', () => {
	assert.deepEqual(urls('![a](https://x.org/a.png) ![b](http://x.org/b_(1).jpg "title") ![c](<https://x.org/c d.png>)'), ['https://x.org/a.png', 'http://x.org/b_(1).jpg', 'https://x.org/c d.png']);
	assert.deepEqual(urls('[![a [1] b](https://x.org/a.png)](https://x.org/page)'), ['https://x.org/a.png']);
	assert.deepEqual(urls('![a](local.png) ![b](data:image/png;base64,xx) \\![c](https://x.org/c.png) [d](https://x.org/d.png)'), []);
	assert.deepEqual(urls('`![a](https://x.org/a.png)` ``x ` ![b](https://x.org/b.png)`` ![c](https://x.org/c.png)'), ['https://x.org/c.png']);
	assert.deepEqual(urls('```md\n![a](https://x.org/a.png)\n\n![a](https://x.org/a.png)\n```\n![c](https://x.org/c.png)'), ['https://x.org/c.png']);
	assert.deepEqual(urls('- ```\n  ![a](https://x.org/a.png)\n\n  x\n  ```\n\n![c](https://x.org/c.png)'), ['https://x.org/c.png']);
	assert.deepEqual(urls('one ` tick\n\n![c](https://x.org/c.png) and ` another'), ['https://x.org/c.png']);
});

test('pictures: long hostile text is read quickly', () => {
	const t0 = Date.now();
	for (const s of ['![', '`', '![a](', '[', '\\', '```\n', '![[', '``` ', '> ', '![a](https://x.org/(']) { findPictures(s.repeat(50000)); samePictureLinks('-pic' + s.repeat(50000)); }
	assert.ok(Date.now() - t0 < 5000, `${Date.now() - t0} ms`);
});

test('pictures: names and types', () => {
	assert.match(pictureName('https://x.org/a/Harbour%20at%20night.JPG?w=8'), /^harbour-at-night-pic[0-9a-z]{14}$/);
	assert.match(pictureName('https://x.org/'), /^image-pic[0-9a-z]{14}$/);
	assert.notEqual(pictureName('https://x.org/a.jpg?w=8'), pictureName('https://x.org/a.jpg?w=9'));
	assert.equal(pictureType(PNG), 'png');
	assert.equal(pictureType(new TextEncoder().encode('<!DOCTYPE html><html><svg></svg></html>').buffer as ArrayBuffer), null);
	assert.equal(pictureType(new TextEncoder().encode('<?xml version="1.0"?>\n<!-- x --><svg xmlns="http://www.w3.org/2000/svg"/>').buffer as ArrayBuffer), 'svg');
});

test('pictures: a link Obsidian rewrote is the same text, anything else is an edit', () => {
	const f = pictureName('https://x.org/a.png') + '.png', t = `x ![alt](${f}) y`;
	for (const same of [`x ![alt](Files/My%20pics/${f}) y`, `x ![alt](<Files/My pics/${f}>) y`, `x ![[Files/${f}|alt]] y`, `x ![alt](../${f}) y`]) assert.equal(hashText(same), hashText(t), same);
	for (const other of [`x ![alt2](${f}) y`, `x [alt](${f}) y`, `x ![alt](${f}) z`, 'x ![alt](https://x.org/a.png) y']) assert.notEqual(hashText(other), hashText(t), other);
});

const picMd = (h: string) => h.replace(/<img src="([^"]*)">/g, '![p]($1)').replace(/<[^>]+>/g, '').trim();
const A = 'https://x.org/a.png', B = 'https://x.org/b.png';
const picSet: SyncSettings = { ...base, savePictures: true };
const src = (html: string, hs: LinkwardenHighlight[] = []) => ({ highlights: async () => hs, readableHtml: async () => html });
const picRun = (links: LinkwardenLink[], set: SyncSettings, rec: Record<string, SyncedRecord>, v: ReturnType<typeof memVault>, s: ReturnType<typeof src>, pv: ReturnType<typeof picVault>) =>
	syncLinks(links, set, rec, v.port, s, 'https://lw', picMd, undefined, undefined, undefined, undefined, false, pv.port);
const only = (v: ReturnType<typeof memVault>) => [...v.files.values()][0] as string;

test('pictures: saved once, linked, and the note still gets new highlights, also after the pictures were moved', async () => {
	const v = memVault(), pv = picVault({ [A]: PNG, [B]: null }), rec: Record<string, SyncedRecord> = {};
	const html = `<p>t <img src="${A}"> <img src="${A}"> <img src="${B}"> end</p>`;
	const r = await picRun([link()], picSet, rec, v, src(html), pv);
	assert.deepEqual([r.created, r.pictures, r.picturesFailed, r.errors.length], [1, 1, 1, 0]);
	const name = [...pv.files.values()][0] as string;
	assert.equal(only(v).split(`![p](${name})`).length, 3);
	assert.ok(only(v).includes(`![p](${B})`));
	await picRun([link()], picSet, rec, v, src(html), pv);
	assert.equal(pv.loads.length, 2, 'nothing is loaded for an unchanged link');
	const path = [...v.files.keys()][0] as string;
	v.files.set(path, only(v).split(`](${name})`).join(`](Files/2027/${name})`));
	const r2 = await picRun([link()], picSet, rec, v, src(html, [hl()]), pv);
	assert.deepEqual([r2.updated, r2.kept], [1, 0]);
	assert.match(only(v), /> second/);
	assert.equal(pv.loads.filter((u) => u === A).length, 1);
	// The server lost the text: it is taken from the note, although Obsidian made the links longer.
	v.files.set(path, only(v).split(`](${name})`).join(`](Files/2027/${name})`));
	await picRun([link({ readable: 'unavailable', updatedAt: '2027-01-01T00:00:00.000Z' })], picSet, rec, v, src(''), pv);
	assert.ok(only(v).includes(`t ![p](${name}) ![p](${name}) ![p](${B}) end`), only(v));
});

test('pictures: nothing is loaded for an edited note, and it stays as it is', async () => {
	const v = memVault(), pv = picVault({ [A]: PNG }), rec: Record<string, SyncedRecord> = {}, html = `<p><img src="${A}"></p>`;
	await picRun([link()], base, rec, v, src(html), pv);
	assert.equal(pv.loads.length, 0, 'off: nothing is loaded');
	const path = [...v.files.keys()][0] as string, mine = inside(only(v), 'my words');
	v.files.set(path, mine);
	const r = await picRun([link()], picSet, rec, v, src(html), pv);
	assert.deepEqual([r.kept, pv.loads.length, only(v)], [1, 0, mine]);
});

test('pictures: switched on later, existing notes get them; switched off, the note goes back to web addresses', async () => {
	const v = memVault(), pv = picVault({ [A]: PNG }), rec: Record<string, SyncedRecord> = {}, html = `<p><img src="${A}"></p>`;
	await picRun([link()], base, rec, v, src(html), pv);
	assert.equal((await picRun([link()], picSet, rec, v, src(html), pv)).updated, 1);
	assert.match(only(v), /-pic[0-9a-z]{14}\.png/);
	for (const k of Object.keys(rec)) delete rec[k]; // "Forget"
	assert.equal((await picRun([link()], picSet, rec, v, src(html), pv)).kept, 0);
	assert.equal((await picRun([link()], base, rec, v, src(html), pv)).updated, 1);
	assert.ok(only(v).includes(A));
});

test('pictures: a site that is down is left alone after three tries; no other content is stored', async () => {
	const web: Record<string, ArrayBuffer | 'down'> = { 'https://ok.org/page': new TextEncoder().encode('<html>' + 'x'.repeat(200)).buffer as ArrayBuffer };
	for (let i = 0; i < 9; i++) web[`https://down.org/${i}.png`] = 'down';
	const pv = picVault(web), ps = new PictureSaver(pv.port), t = Object.keys(web).map((u) => `![](${u})`).join('\n');
	assert.equal(await ps.localize(t, 'n.md'), t);
	assert.deepEqual([pv.loads.length <= 7, ps.failed, ps.saved, pv.files.size, ps.pending()?.[0]], [true, 10, 0, 0, 1]);
});

test('pictures: the note is there before its pictures are placed; interrupted or edited meanwhile', async () => {
	const html = `<p><img src="${A}"></p>`;
	for (const what of ['edit', 'stop'] as const) {
		const v = memVault(), pv = picVault({ [A]: PNG }), rec: Record<string, SyncedRecord> = {}; let stop = false, there = 0;
		const save = pv.port.save, mine = 'my words';
		pv.port.save = async (n: string) => { const [p, t] = [...v.files][0] as [string, string]; there++; if (what === 'edit') v.files.set(p, inside(t, mine)); else stop = true; return save(n); };
		const r = await syncLinks([link()], picSet, rec, v.port, src(html), 'https://lw', picMd, undefined, undefined, () => stop, undefined, false, pv.port);
		assert.deepEqual([there, r.created, r.errors.length], [1, 1, 0]);
		stop = false;
		const r2 = await picRun([link()], picSet, rec, v, src(html), pv);
		if (what === 'edit') assert.ok(only(v).includes('\n' + mine + '\n') && only(v).includes(A) && r2.updated === 0);
		else assert.ok(/-pic/.test(only(v)) && pv.loads.length === 1);
	}
});

const PIC = 'https://x.org/harbour.png', GONE = 'https://x.org/gone.png';
const picHtml = `<p>Hi <img src="${PIC}"> <img src="${GONE}"></p>`;
function picPort(onSave?: () => void) {
	const names = new Map<string, string>(), loads: string[] = [], png = new Uint8Array(200);
	png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
	return { names, loads, find: (c: string) => names.get(c) ?? null, load: async (u: string) => { loads.push(u); return u === PIC ? png.buffer : null; },
		save: async (n: string) => { onSave?.(); names.set(pictureCode(n) as string, n); return n; } };
}
const firstNote = (f: Map<string, string>) => [...f.values()][0] as string;
const picSync = (version: number, savePictures: boolean, updateMode: 'update' | 'create-once', rec: Record<string, SyncedRecord>, v: ReturnType<typeof memVault>, p: ReturnType<typeof picPort>) =>
	syncLinks([link({ updatedAt: `2026-12-0${version}T10:00:00.000Z` })], { ...base, savePictures, updateMode }, rec, v.port, src(picHtml + (version > 1 ? '<p>second version</p>' : '')), 'https://lw', picMd, undefined, undefined, undefined, undefined, false, p);

test('review: names and web addresses that only look like ours are left alone', () => {
	for (const t of ['![a](https://cdn.e.org/img/profile-picture1234567.jpg)', '![a](img/profile-picture1234567.jpg)', '![[x/big-picturegallery.jpg]]', '![a](x/a-pic0123456789abcd.png)']) { assert.equal(samePictureLinks(t), t); assert.equal(pictureCode(t.replace(/^.*\/|\W+$/g, '')), null); }
	const f = pictureName('https://x.org/a.png') + '.png';
	assert.ok(pictureCode(f)); assert.equal(pictureCode('My own ' + f), pictureCode(f));
	assert.equal(samePictureLinks(`![a](https://my.org/${f})`), `![a](https://my.org/${f})`);
	assert.equal(samePictureLinks(`![a](Pics%20(old)/${f} "Harbour")`), `![a](${f} "Harbour")`);
	assert.equal(samePictureLinks(`![a](Pics/${f} 'H \\' b')`), `![a](${f} 'H \\' b')`);
	assert.equal(samePictureLinks(`![a](<Pics (old/${f}> "Harbour")`), `![a](${f} "Harbour")`);
});

test('review: hostile pictures, fences and broken links', () => {
	const t0 = Date.now();
	assert.equal(pictureType(new TextEncoder().encode('<!---->'.repeat(500) + '<p>').buffer as ArrayBuffer), null);
	for (const s of ['```js\n', '~~~x\n', '> ```x\n', '- ~~~\n', '---\n', '![a](https://x.org/a "', "![a](https://x.org/a '", '![a](https://x.org/a.png) ', 'a', '-', '-pic', 'a\\']) { findPictures(s.repeat(200_000 / s.length)); findPictures('---\n' + s.repeat(200_000 / s.length)); sameEitherWay('-pic' + s.repeat(200_000 / s.length)); }
	assert.ok(Date.now() - t0 < 5000, `${Date.now() - t0} ms`);
	for (const t of ['![a](<https://e.org/a.png\nnext line)', '![a](https://e.org/a b.png)', '![a](https://e.org/a.png', '```\n![a](https://e.org/a.png)', '![a](https://e.org:99999/a.png)', '![a](http://[x/a.png)', '---\ntitle: "![a](https://e.org/a.png)"\n---\nx']) assert.deepEqual(urls(t), [], t);
	assert.deepEqual(urls('---\na: 1\n---\n![a](https://e.org/a.png)\n> ```\n> x\n\n![b](https://e.org/b.png)\n\n---\n![c](https://e.org/c.png \'t\')'), ['https://e.org/a.png', 'https://e.org/b.png', 'https://e.org/c.png']);
});

test('review: addresses in the home network only on the own server; a failing disk does not stop the note', async () => {
	const all = ['http://192.168.1.1/a.png', 'http://router/a.png', 'http://127.0.0.1/a.png', 'http://[::1]/a.png', 'http://10.0.0.5/a.png', 'http://2130706433/a.png', 'http://nas.local/a.png', 'http://localhost./a.png', 'http://fritz.box/a.png', 'http://100.100.1.1/a.png', 'http://pc.tail1.ts.net/a.png', 'http://192.168.1.1:8080/a.png'];
	const pv = picVault(Object.fromEntries([...all, A].map((u) => [u, PNG]))), t = [...all, A].map((u) => `![](${u})`).join(' ');
	await new PictureSaver(pv.port, 'http://192.168.1.1:8080').localize(t, 'n.md', 'http://nas.local/post');
	assert.deepEqual(pv.loads.sort(), ['http://192.168.1.1:8080/a.png', 'http://nas.local/a.png', A].sort());
	pv.port.save = async () => { throw new Error('disk full'); };
	const ps = new PictureSaver(pv.port); assert.equal(await ps.localize(`![](${B}) ![](https://x.org/c.png)`, 'n.md'), `![](${B}) ![](https://x.org/c.png)`);
});

test('pictures: a site that was down is asked again later, five times at most; a picture that is not there is not', async () => {
	for (const mode of ['update', 'create-once'] as const) {
		const v = memVault(), p = picPort(), rec: Record<string, SyncedRecord> = {}, now = Date.now; let down = true, asked = 0, hours = 0;
		const load = p.load; p.load = async (u: string) => { if (u === PIC) { asked++; if (down) throw new Error('down'); } return load(u); };
		Date.now = () => now() + hours * 3_600_000;
		try {
			await picSync(1, true, mode, rec, v, p);
			await picSync(1, true, mode, rec, v, p); assert.equal(asked, 1, 'not at once');
			for (let i = 0; i < 9; i++) { hours += 20; await picSync(1, true, mode, rec, v, p); }
			assert.equal(asked, 5);
			for (const k of Object.keys(rec)) rec[k]!.pics = [1, 0];
			down = false; const r = await picSync(1, true, mode, rec, v, p);
			assert.deepEqual([asked, r.pictures, p.loads.filter((u) => u === GONE).length <= 7], [6, 1, true]);
			assert.match(firstNote(v.files), /-pic[0-9a-z]{14}\.png/);
			assert.equal(Object.values(rec)[0]!.pics, undefined);
			const r2 = await picSync(1, true, mode, rec, v, p); assert.deepEqual([asked, r2.kept, r2.updated], [6, 0, 0]);
			if (mode === 'update') assert.equal((await picSync(2, true, mode, rec, v, p)).updated, 1);
		} finally { Date.now = now; }
	}
});

test('pictures: none for a template without the article text; an edited note is not touched by a late picture', async () => {
	const v = memVault(), p = picPort(), rec: Record<string, SyncedRecord> = {};
	const load = p.load; p.load = async () => { throw new Error('down'); };
	await picSync(1, true, 'create-once', rec, v, p);
	p.load = load; for (const k of Object.keys(rec)) rec[k]!.pics = [0, 0];
	const path = [...v.files.keys()][0] as string, mine = inside(firstNote(v.files), 'mine'); v.files.set(path, mine);
	await picSync(1, true, 'create-once', rec, v, p);
	assert.deepEqual([p.loads.length, firstNote(v.files)], [0, mine]);
	await syncLinks([link()], { ...base, savePictures: true, noteTemplate: '{{title}}' }, {}, memVault().port, src(picHtml), 'https://lw', picMd, undefined, undefined, undefined, undefined, false, p);
	assert.equal(p.loads.length, 0);
});

test('pictures: loaded side by side, saved one after another', async () => {
	const us = Array.from({ length: 12 }, (_, i) => `https://x.org/${i}.png`), pv = picVault(Object.fromEntries(us.map((u) => [u, PNG]))); let busy = 0, most = 0, loading = 0, mostLoading = 0;
	const load = pv.port.load, save = pv.port.save, wait = () => new Promise((r) => setTimeout(r, 3));
	pv.port.load = async (u) => { mostLoading = Math.max(mostLoading, ++loading); await wait(); loading--; return load(u); };
	pv.port.save = async (n) => { most = Math.max(most, ++busy); await wait(); busy--; if (n.startsWith('3-')) throw new Error('disk'); return save(n); };
	const ps = new PictureSaver(pv.port); await ps.localize(us.map((u) => `![](${u})`).join(' '), 'n.md');
	assert.deepEqual([most, mostLoading, ps.saved, ps.failed], [1, 4, 11, 1]);
});

test('review 2: late pictures also when the article is no longer in the list, and after the records were lost', async () => {
	for (const lost of [false, true]) {
		const v = memVault(), p = picPort(), rec: Record<string, SyncedRecord> = {}, load = p.load;
		p.load = async () => { throw new Error('down'); };
		await picSync(1, true, 'create-once', rec, v, p);
		p.load = load;
		if (lost) { for (const k of Object.keys(rec)) delete rec[k]; await picSync(1, true, 'create-once', rec, v, p); }
		else { for (const k of Object.keys(rec)) rec[k]!.pics = [1, 0]; await syncLinks([], { ...base, savePictures: true, updateMode: 'create-once' }, rec, v.port, src(''), 'https://lw', picMd, undefined, undefined, undefined, undefined, false, p); }
		assert.match(firstNote(v.files), /-pic[0-9a-z]{14}\.png/, String(lost));
		assert.equal(v.files.size, 1);
	}
});

test('review 3: broken pictures do not block the good ones of the same site; home network pictures wait for their article', async () => {
	const page = new TextEncoder().encode('<!DOCTYPE html><html>' + 'x'.repeat(200)).buffer as ArrayBuffer;
	for (const broken of [page, 'later'] as const) {
		const bad = [1, 2, 3, 4, 5, 6].map((i) => `https://x.org/bad${i}.png`), good = Array.from({ length: 20 }, (_, i) => `https://x.org/good${i}.png`);
		const pv = picVault(Object.fromEntries([...bad.map((u) => [u, broken]), ...good.map((u) => [u, PNG])])), ps = new PictureSaver(pv.port);
		await ps.localize([...bad, ...good].map((u) => `![](${u})`).join(' '), 'n.md');
		assert.deepEqual([ps.saved, ps.failed, ps.pending()?.[0]], [20, 6, 1]);
	}
	const pv = picVault({ 'http://nas.local/a.png': PNG }), ps = new PictureSaver(pv.port), t = '![](http://nas.local/a.png)';
	await ps.localize(t, 'n.md', null); assert.deepEqual([pv.loads.length, ps.pending([2, 5])], [0, [2, 5]]);
	await ps.localize(t, 'n.md', 'http://nas.local/post'); assert.deepEqual([ps.saved, ps.pending()], [1, undefined]);
});

test('review 3: the last pass does not write over a record that came from another device', async () => {
	const v = memVault(), rec: Record<string, SyncedRecord> = {}, late = picPort(), load = late.load; late.load = async () => { throw new Error('down'); };
	await picSync(1, true, 'update', rec, v, late); const id = Object.keys(rec)[0] as string; rec[id]!.pics = [0, 0];
	const other: SyncedRecord = { ...rec[id] as SyncedRecord, signature: 'from the other device' };
	late.load = async (u: string) => { rec[id] = other; return load(u); };
	await syncLinks([], { ...base, savePictures: true }, rec, v.port, src(''), 'https://lw', picMd, undefined, undefined, undefined, undefined, false, late);
	assert.equal(rec[id], other);
});

test('own text below a note: found by the hash of our part, put back after one empty line', () => {
	const ours = '---\nid: 1\n---\n# T\n\n> quote\n\nlast line\n', h = hashText(ours);
	for (const tail of ['', '\n', 'mine', '\nmine\n', '\n\n\n## Mine\n\n- a\n', '---\nx\n---', '\n![[my.png]]']) {
		const o = splitOwn(ours + tail, h);
		assert.equal((o?.ours ?? '') + (o?.tail ?? ''), ours + tail); assert.equal(hashText(o!.ours), h); assert.equal(o!.tail.trim(), tail.trim());
		const c = splitOwn((ours + tail).replace(/\n/g, '\r\n'), h); assert.equal(c!.tail.trim(), tail.trim().replace(/\n/g, '\r\n'));
		const next = joinOwn('new\n\n', o!.tail); // stays the same from now on
		if (tail.trim()) { assert.match(next, /^new\n\n/); assert.ok(next.endsWith(tail)); assert.equal(joinOwn('new\n', splitOwn(next, hashText('new'))!.tail), next); } else assert.equal(next, 'new\n\n');
	}
	for (const bad of ['x' + ours + 'mine', ours.replace('quote', 'quotes') + 'mine', ours.trimEnd() + ' mine', 'mine', '', ours.slice(0, 20)]) assert.equal(splitOwn(bad, h), null, bad);
	// Records of two devices differ: what a newer sync wrote is not the user's.
	const own = { ours: 'a\n', tail: '\n> b\n' };
	assert.deepEqual(checkTail(own, 'a\n\n> b\n\n> c\n'), { ours: 'a\n\n> b\n', tail: '' });
	assert.equal(checkTail(own, 'a\n\n> c\n\n> b\n'), null);
	assert.deepEqual(checkTail(own, 'a\n\n> c\n'), own);
});

const STEP = (v: ReturnType<typeof memVault>, rec: Record<string, SyncedRecord>, n: number, discard?: string) =>
	syncLinks([link({ description: 'step ' + n, updatedAt: `2026-12-${10 + n}T00:00:00.000Z` })], base, rec, v.port, src0({ html: '<p>Body ' + 'x'.repeat(n) + '</p>' }), 'https://lw', md, undefined, undefined, undefined, discard);

test('own text below a note stays through every update; also if an older version had stopped at it', async () => {
	let seed = 7; const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
	const words = ['mine', '- [ ] task', '', '> my quote', '```\ncode\n```', '# My heading', 'ä 😀 ', '![[own.png]]', '---', '\tindented'];
	for (let round = 0; round < 60; round++) {
		const v = memVault(), rec: Record<string, SyncedRecord> = {};
		await STEP(v, rec, 0);
		let tail = '';
		for (let step = 1; step < 6; step++) {
			if (rnd(3)) { const add = '\nthought ' + round + '\n' + Array.from({ length: 1 + rnd(4) }, () => words[rnd(words.length)]).join('\n') + (rnd(2) ? '\n' : ' my end'); tail += add; v.files.set(P, v.files.get(P)! + add); }
			if (!rnd(5)) rec['5'] = { ...rec['5'], kept: 'left alone by an older version' };
			const r = await STEP(v, rec, step), now = v.files.get(P)!;
			assert.deepEqual([r.updated, r.kept, r.errors], [1, 0, []], now);
			assert.ok(now.trimEnd().endsWith(tail.trimEnd()), `round ${round}: ${JSON.stringify([now.slice(-200), tail])}`);
			assert.ok(now.includes('step ' + step) && !now.includes('step ' + (step - 1)), now);
			assert.equal(now.split('linkwarden_id:').length, 2, now);
			assert.equal((await STEP(v, rec, step)).updated, 0); assert.equal(v.files.get(P), now);
		}
	}
	// A change in our part as well: the note is left alone. Discarding removes both.
	const v = memVault(), rec: Record<string, SyncedRecord> = {};
	await STEP(v, rec, 0);
	const both = inside(v.files.get(P)!, 'here') + '\nand there'; v.files.set(P, both);
	assert.deepEqual([(await STEP(v, rec, 1)).kept, v.files.get(P)], [1, both]);
	assert.equal((await STEP(v, rec, 1, P)).updated, 1);
	assert.doesNotMatch(v.files.get(P)!, /here|and there/);
});
