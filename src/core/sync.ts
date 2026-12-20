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
	path: string;
	signature: string; // link updatedAt + highlight ids/updatedAt: changes when either changes
}

export interface VaultPort {
	ensureFolder(path: string): Promise<void>;
	exists(path: string): Promise<boolean>;
	write(path: string, text: string): Promise<void>;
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

export function signature(l: LinkwardenLink, hs: LinkwardenHighlight[]): string {
	return [l.updatedAt, ...hs.map((h) => `${h.id}:${h.updatedAt}`).sort()].join('|');
}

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
	onProgress?: (done: number, total: number) => void
): Promise<SyncResult> {
	const r: SyncResult = { created: 0, updated: 0, skipped: 0, errors: [] };
	const templated = settings.folder.includes('{{');
	if (!templated) await vault.ensureFolder(settings.folder);
	const todo = links.filter((l) => passesFilters(l, settings));
	r.skipped += links.length - todo.length;
	let done = 0;
	for (const l of todo) {
		onProgress?.(++done, todo.length);
		try {
			const key = String(l.id);
			const prev = synced[key];
			if (prev && settings.updateMode === 'create-once') { r.skipped++; continue; }
			// Highlights don't change a link's updatedAt, so they are fetched for every link we may write.
			const hs = await source.highlights(l.id);
			if (settings.onlyWithHighlights && hs.length === 0) { r.skipped++; continue; }
			const sig = signature(l, hs);
			if (prev && prev.signature === sig) { r.skipped++; continue; }
			const html = settings.includeContent ? await source.readableHtml(l.id) : '';
			const vars = linkVariables(l, hs, serverUrl, htmlToMd, settings.tagPrefix, html);
			const folder = templated ? linkFolder(settings.folder, vars) : settings.folder;
			if (templated && !prev) await vault.ensureFolder(folder);
			let path = prev?.path ?? joinPath(folder, noteFileName(vars, settings.fileNameTemplate));
			if (!prev && (await vault.exists(path))) path = path.replace(/\.md$/, ` (${l.id}).md`);
			await vault.write(path, noteText(vars, settings.noteTemplate));
			synced[key] = { path, signature: sig };
			if (prev) r.updated++; else r.created++;
		} catch (err) {
			r.errors.push(`#${l.id} ${l.name}: ${(err as Error).message}`);
		}
	}
	return r;
}
