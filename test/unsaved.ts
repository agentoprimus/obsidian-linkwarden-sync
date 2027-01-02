// Words typed in an open note that Obsidian has not saved yet (it saves about two seconds after the last key). Up to version 0.4.0 a sync
// that wrote the note at that moment lost them: Obsidian's merge drops them (seen in the real Obsidian 1.16.2, 2027-01-02).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { api, article, desk, MarkdownView } from './kit';
const P = `${api.folder}/T.md`;

/** A synced note, open in the editor. A change of the file from outside replaces what the editor shows, as Obsidian's merge did in the real app. */
async function opened(set: Record<string, unknown> = {}) {
	const d = await desk([article(7)], set); await d.sync(); const file = d.v.file(P) as any, log: string[] = [];
	const view: any = Object.assign(Object.create(MarkdownView.prototype), { file, shown: file.data, during: '', getViewType: () => 'markdown', getViewData: () => view.shown, setViewData(t: string) { view.shown = t; },
		async save() { log.push('save'); const t = view.shown; view.shown += view.during; await Promise.resolve(); file.data = t; } });
	d.app.workspace.getLeavesOfType = (t: string) => (t === 'markdown' ? [{ view }] : []);
	const process = d.v.process.bind(d.v); d.v.process = async (f: any, fn: any) => { log.push('process'); const old = file.data, r = await process(f, fn); if (f === file && file.data !== old) view.shown = file.data; return r; };
	const change = (html: string) => { d.articles[0]!.n++; d.articles[0]!.html = html; };
	return { d, view, file, log, change };
}

test('words typed in the open note and not saved yet survive a sync, and the update comes later', async () => {
	const { d, view, change, log } = await opened(); view.shown += '\ntyped just now\n'; change('two'); await d.sync();
	assert.match(view.shown, /typed just now/, 'lost'); assert.doesNotMatch(d.v.text(P)!, /two/); assert.deepEqual(log, [], 'nothing is written, not even saved');
	await view.save(); await d.sync(); assert.match(d.v.text(P)!, /two\n+typed just now/); assert.equal(view.shown, d.v.text(P));
});
test('words typed while the open note is being written survive', async () => {
	const { d, view, change, log } = await opened(); view.during = '\ntyped meanwhile\n'; change('two'); await d.sync();
	assert.match(view.shown, /two\n+typed meanwhile/); assert.deepEqual(log, ['save'], 'written through the editor');
	view.during = ''; await view.save(); change('three'); await d.sync(); assert.match(d.v.text(P)!, /three\n+typed meanwhile/);
});
test('two open views of the note both get the update', async () => {
	const { d, view, change } = await opened(), b = Object.assign(Object.create(MarkdownView.prototype), view, { getViewData: () => b.shown, setViewData(t: string) { b.shown = t; } });
	d.app.workspace.getLeavesOfType = () => [{ view }, { view: b }]; change('two'); await d.sync(); assert.match(d.v.text(P)!, /two/); assert.equal(view.shown, d.v.text(P)); assert.equal(b.shown, d.v.text(P));
	b.shown += '\nin the second\n'; change('three'); await d.sync(); assert.doesNotMatch(d.v.text(P)!, /three/); assert.match(b.shown, /in the second/);
});
test('a canvas card or page preview that is being edited is left alone, and the update comes later', async () => {
	const { d, file, change } = await opened(); d.app.workspace.getLeavesOfType = () => []; d.app.workspace.activeEditor = { file }; change('two'); await d.sync(); assert.doesNotMatch(d.v.text(P)!, /two/);
	d.app.workspace.activeEditor = null; await d.sync(); assert.match(d.v.text(P)!, /two/);
});
test('"Discard my edits" also drops what was typed a moment ago, at the first try', async () => {
	const { d, view } = await opened(); view.shown = view.shown.replace('text 7', 'my text'); await d.sync({ id: 7, path: P }); assert.match(d.v.text(P)!, /text 7/); assert.equal(view.shown, d.v.text(P)); assert.doesNotMatch(view.shown, /my text/);
});
test('a note that begins with a byte order mark is updated', async () => {
	const d = await desk([article(7)]); await d.sync(); const file = d.v.file(P) as any, read = d.v.read.bind(d.v); file.data = '\uFEFF' + file.data;
	d.v.read = async (f: any) => (await read(f)).replace(/^\uFEFF/, ''); d.articles[0]!.n++; d.articles[0]!.html = 'two'; await d.sync(); assert.match(d.v.text(P)!, /two/);
});
test('an open note that is no longer what the sync has read is left alone', async () => {
	const { d, view } = await opened(), was = d.v.text(P); assert.equal(await d.plugin.vaultPort().replace(P, 'new', 'another'), false); assert.equal(d.v.text(P), was); assert.equal(view.shown, was);
});
test('two views: the second is saved together with the first, and a write that fails leaves the old text in the editor', async () => {
	const { d, view, file, change } = await opened(), b = Object.assign(Object.create(MarkdownView.prototype), view, { saved: 0, getViewData: () => b.shown, setViewData(t: string) { b.shown = t; }, async save() { b.saved++; } });
	d.app.workspace.getLeavesOfType = () => [{ view }, { view: b }]; change('two'); await d.sync(); assert.equal(b.saved, 1); assert.match(d.v.text(P)!, /two/);
	const was = file.data, save = view.save; view.save = async () => { throw new Error('disk full'); }; change('three'); await d.sync(); assert.equal(view.shown, was); assert.equal(b.shown, was); assert.equal(file.data, was);
	view.save = save; await d.sync(); assert.match(d.v.text(P)!, /three/); assert.equal(view.shown, d.v.text(P)); // the next sync does it
});
