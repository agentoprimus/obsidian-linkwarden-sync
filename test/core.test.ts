// Tests for the Obsidian-independent core. Unit tests always run; the live test runs against a local
// Linkwarden when LW_URL and LW_TOKEN are set (see test/README.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { linkVariables, noteFileName, noteText, highlightsMarkdown } from '../src/core/note';
import { LinkwardenClient } from '../src/core/api';
import { syncLinks, passesFilters, parseList, signature, linkFolder, type SyncSettings, type SyncedRecord } from '../src/core/sync';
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
		ensureFolder: async (p: string) => { folders.add(p); },
		exists: async (p: string) => files.has(p),
		write: async (p: string, t: string) => { files.set(p, t); },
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
	assert.deepEqual([r.created, r.updated], [0, 1]);
	assert.equal(synced['5'].path, 'LW/A quoted title (5-2).md');
	assert.equal(v.files.size, 3);
	// moved + renamed note is found by its linkwarden_id after Forget
	const text = v.files.get('LW/A quoted title (5-2).md')!; v.files.delete('LW/A quoted title (5-2).md'); v.files.set('Elsewhere/Mine.md', text);
	for (const k of Object.keys(synced)) delete synced[k];
	const port2 = { ...v.port, findNote: (id: number) => [...v.files.entries()].find(([, t]) => t.includes(`linkwarden_id: ${id}`))?.[0] ?? null };
	r = await syncLinks([link({ updatedAt: '2026-12-05T12:00:00.000Z' })], base, synced, port2, src, 'https://lw', md);
	assert.deepEqual([r.created, r.updated], [0, 1]);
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
	assert.equal(r.updated, 1);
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
