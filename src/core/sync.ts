// Sync engine, independent of Obsidian: decides which links become / update notes.
import type { LinkwardenHighlight, LinkwardenLink } from './types';
import { linkVariables, noteFileName, noteText, type HtmlToMarkdown } from './note';
import { renderTemplate, sanitizeFileName } from './text';

export type UpdateMode = 'create-once' | 'update';

export interface SyncSettings {
	folder: string; // may contain variables, e.g. "Linkwarden/{{collection}}"
	collections?: string[]; // only links in these collections (names, case-insensitive); empty = all
	includeTags?: string[];
	excludeTags?: string[];
	onlyWithHighlights: boolean;
	includeContent: boolean; // fetch the readable archive into {{content}}
	updateMode: UpdateMode;
	fileNameTemplate: string;
	noteTemplate: string;
	tagPrefix: string;
}

/** What the plugin remembers per synced link (kept in plugin data). */
export interface SyncedRecord {
	path: string; // '' after the user deleted the note: never recreated
	signature: string; // link updatedAt + highlight ids/updatedAt + output settings: changes when any of them changes
}

export interface VaultPort {
	ensureFolder(path: string): Promise<void>;
	exists(path: string): Promise<boolean>;
	write(path: string, text: string): Promise<void>;
	read?(path: string): Promise<string>; // to recognise a note this plugin wrote earlier (front matter linkwarden_id)
	findNote?(linkId: number): string | null; // path of a note anywhere in the vault whose front matter has this linkwarden_id
}

export interface SourcePort {
	highlights(linkId: number): Promise<LinkwardenHighlight[]>;
	readableHtml(linkId: number): Promise<string>;
}

export interface SyncResult {
	created: number;
	updated: number;
	skipped: number;
	errors: string[];
}

export function parseList(s: string): string[] {
	return s.split(',').map((t) => t.trim().toLowerCase()).filter(Boolean);
}

export function passesFilters(l: LinkwardenLink, s: Pick<SyncSettings, 'collections' | 'includeTags' | 'excludeTags'>): boolean {
	const col = (l.collection?.name ?? '').toLowerCase();
	if (s.collections?.length && !s.collections.includes(col)) return false;
	const tags = new Set((l.tags ?? []).map((t) => t.name.toLowerCase()));
	if (s.excludeTags?.some((t) => tags.has(t))) return false;
	return !s.includeTags?.length || s.includeTags.some((t) => tags.has(t));
}

/** Short stable hash (djb2) of the settings that change a note's text. */
export function outputKey(s: Pick<SyncSettings, 'noteTemplate' | 'includeContent' | 'tagPrefix'>): string {
	const str = `${s.noteTemplate}\u0000${s.includeContent ? 1 : 0}\u0000${s.tagPrefix}`;
	let h = 5381;
	for (let i = 0; i < str.length; i++) h = ((h * 33) ^ str.charCodeAt(i)) >>> 0;
	return h.toString(36);
}

export function signature(l: LinkwardenLink, hs: LinkwardenHighlight[], key = ''): string {
	return [l.updatedAt, ...hs.map((h) => `${h.id}:${h.updatedAt}`).sort(), key].join('|');
}

const ownsNote = (text: string, id: number) => new RegExp(`^linkwarden_id:\\s*"?${id}"?\\s*$`, 'm').test(text);

export function linkFolder(folderTemplate: string, vars: Record<string, string>): string {
	if (!folderTemplate.includes('{{')) return folderTemplate;
	return folderTemplate.split('/')
		.map((seg) => (seg.includes('{{') ? renderTemplate(seg, vars).trim() : seg))
		.filter((seg) => seg !== '')
		.map((seg) => sanitizeFileName(seg, 80))
		.join('/');
}

function joinPath(folder: string, name: string): string {
	const f = folder.replace(/^\/+|\/+$/g, '');
	return f ? `${f}/${name}` : name;
}

export async function syncLinks(
	links: LinkwardenLink[],
	settings: SyncSettings,
	synced: Record<string, SyncedRecord>,
	vault: VaultPort,
	source: SourcePort,
	serverUrl: string,
	htmlToMd: HtmlToMarkdown,
	onProgress?: (done: number, total: number) => void,
	onCheckpoint?: () => Promise<void> // called every 25 written notes, so an interrupted sync keeps its records
): Promise<SyncResult> {
	const r: SyncResult = { created: 0, updated: 0, skipped: 0, errors: [] };
	const templated = settings.folder.includes('{{');
	if (!templated) await vault.ensureFolder(settings.folder);
	const todo = links.filter((l) => passesFilters(l, settings));
	r.skipped += links.length - todo.length;
	const key = outputKey(settings);
	let done = 0, written = 0;
	for (const l of todo) {
		onProgress?.(++done, todo.length);
		try {
			const id = String(l.id);
			let prev = synced[id];
			if (prev && prev.path === '') { r.skipped++; continue; } // the user deleted this note
			if (prev && settings.updateMode === 'create-once') { r.skipped++; continue; }
			// Highlights don't change a link's updatedAt, so they are fetched for every link we may write.
			const hs = await source.highlights(l.id);
			if (settings.onlyWithHighlights && hs.length === 0) { r.skipped++; continue; }
			const sig = signature(l, hs, key);
			if (prev && prev.signature === sig) { r.skipped++; continue; }
			const html = settings.includeContent && l.readable && l.readable !== 'unavailable' ? await source.readableHtml(l.id) : '';
			const vars = linkVariables(l, hs, serverUrl, htmlToMd, settings.tagPrefix, html);
			if (!prev) {
				const found = vault.findNote?.(l.id); // e.g. after "Forget": the note may have been moved or renamed
				if (found) prev = { path: found, signature: '' };
				if (prev && settings.updateMode === 'create-once') { synced[id] = { path: prev.path, signature: sig }; r.skipped++; continue; }
			}
			let path = prev?.path ?? '';
			if (!prev) {
				const folder = templated ? linkFolder(settings.folder, vars) : settings.folder;
				if (templated) await vault.ensureFolder(folder);
				const want = joinPath(folder, noteFileName(vars, settings.fileNameTemplate));
				path = want;
				// Never overwrite a file we don't know: adopt it only if it is our note for this link (after "Forget"
				// or an interrupted sync), otherwise pick a free name.
				for (let n = 1; await vault.exists(path); n++) {
					if (vault.read && ownsNote(await vault.read(path), l.id)) {
						prev = { path, signature: '' };
						break;
					}
					path = want.replace(/\.md$/, n === 1 ? ` (${l.id}).md` : ` (${l.id}-${n}).md`);
				}
				if (prev && settings.updateMode === 'create-once') { synced[id] = { path, signature: sig }; r.skipped++; continue; }
			}
			await vault.write(path, noteText(vars, settings.noteTemplate));
			synced[id] = { path, signature: sig };
			if (prev) r.updated++; else r.created++;
			if (onCheckpoint && ++written % 25 === 0) await onCheckpoint();
		} catch (err) {
			r.errors.push(`#${l.id} ${l.name}: ${(err as Error).message}`);
		}
	}
	return r;
}
