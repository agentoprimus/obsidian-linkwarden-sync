import { App, MarkdownView, TFile } from 'obsidian';
import { hashText } from './core/text';

const plain = (s: string): string => s.replace(/\r\n?/g, '\n');
const views = (app: App, file: TFile): MarkdownView[] => app.workspace.getLeavesOfType('markdown').map((l) => l.view).filter((v): v is MarkdownView => v instanceof MarkdownView && v.file === file);

/**
 * Writes a note only if it is still what the sync has read.
 * Obsidian saves what is typed in an open note about two seconds later, and a change of the file from outside before that loses
 * those words, also words typed during the write. So an open note is changed in its editor, and only if the editor shows what
 * the file holds. Otherwise: not now, the next sync comes back to it.
 */
export async function replaceNote(app: App, file: TFile, text: string, expectedHash: string): Promise<boolean> {
	// A card in a canvas or a page preview that is being edited
	const active = app.workspace.activeEditor;
	if (active && !(active instanceof MarkdownView) && active.file === file) return false;
	if (views(app, file).length) {
		const cur = await app.vault.read(file), open = views(app, file); // no await from here to setViewData: nobody can type in between
		if (open[0]) {
			if (hashText(cur) !== expectedHash || !open.every((v) => plain(v.getViewData()) === plain(cur))) return false;
			for (const v of open) v.setViewData(text, false);
			try { await Promise.all(open.map((v) => v.save())); } catch (e) { // every view, or one that is not saved would merge the change of the other
				for (const v of open) if (v.file === file && v.getViewData() === text) v.setViewData(cur, false); // the file still has the old text
				throw e;
			}
			return true;
		}
	}
	let ok = false;
	await app.vault.process(file, (cur) => { ok = hashText(cur.replace(/^\uFEFF/, '')) === expectedHash; return ok ? text : cur; }); // vault.read leaves out a BOM, process does not
	return ok;
}

/** For "Discard my edits": what was typed a moment ago is part of these edits. */
export async function saveOpen(app: App, path: string): Promise<void> {
	const f = app.vault.getAbstractFileByPath(path);
	if (f instanceof TFile) for (const v of views(app, f)) await v.save();
}
