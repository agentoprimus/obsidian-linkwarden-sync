// Sync engine, independent of Obsidian: decides which links become / update notes.
import type { LinkwardenHighlight, LinkwardenLink } from './types';
import { linkVariables, noteFileName, noteText, type HtmlToMarkdown } from './note';
import { LinkwardenError } from './api';
import { PictureSaver, samePictureLinks, type PicturePort } from './pictures';
import { hashText, plain, renderTemplate, sameText, sanitizeFileName } from './text';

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
	savePictures?: boolean; // save the pictures of the article text in the vault
}

/** What the plugin remembers per synced link (kept in plugin data). Fields marked optional are missing in records written before 0.2.0. */
export interface SyncedRecord {
	path: string; // '' after the user deleted the note: never recreated
	was?: string; // where the note was when a sync did not find it: it may still arrive from another device
	signature: string; // link updatedAt + highlight ids/updatedAt + output settings: changes when any of them changes
	hash?: string; // hash of the text we last wrote; a different text on disk means the user edited the note
	created?: string; // the link's createdAt: after a move to another server the same id is a different link
	text?: boolean; // the note has the article text; false = it was wanted, but Linkwarden did not have it yet
	kept?: string; // signature of the change we did not apply because the user edited the note
	at?: [number, number]; // where the article text is in the note, to keep it when the server no longer has it
}

export interface VaultPort {
	ensureFolder(path: string): Promise<string>; // returns the folder's real path (its case can differ on macOS and Windows)
	exists(path: string): Promise<boolean>; // is the name taken? (on macOS and Windows also when only the case differs)
	isNote(path: string): boolean; // exactly this path is a file in the vault
	create(path: string, text: string): Promise<void>;
	/** Replace the text only if the current text still has this hash; false = it changed in the meantime. */
	replace(path: string, text: string, expectedHash: string): Promise<boolean>;
	read(path: string): Promise<string>;
	/** Path of a note anywhere in the vault with this linkwarden_id. Its url must match too; a note without one counts only if needUrl is false. */
	findNote?(linkId: number, url: string, needUrl: boolean): string | null;
}

export interface SourcePort {
	highlights(linkId: number): Promise<LinkwardenHighlight[]>;
	readableHtml(linkId: number): Promise<string>;
}

export interface SyncResult {
	created: number;
	updated: number;
	skipped: number;
	pictures: number; // saved in the vault
	picturesFailed: number;
	kept: number; // changed in Linkwarden, but the user edited the note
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
export function outputKey(s: Pick<SyncSettings, 'noteTemplate' | 'includeContent' | 'tagPrefix' | 'savePictures'>): string {
	const str = `${s.noteTemplate}\u0000${s.includeContent ? 1 : 0}\u0000${s.tagPrefix}${s.savePictures ? '\u0000pictures' : ''}`; // nothing added when off: existing notes keep their signature
	let h = 5381;
	for (let i = 0; i < str.length; i++) h = ((h * 33) ^ str.charCodeAt(i)) >>> 0;
	return h.toString(36);
}

export function signature(l: LinkwardenLink, hs: LinkwardenHighlight[], key = ''): string {
	return [l.updatedAt, ...hs.map((h) => `${h.id}:${h.updatedAt}`).sort(), key].join('|');
}

/** Our note for this link? Looks only at the front matter: the id must match, and the url too if there is one. */
export function ownsNote(text: string, id: number, url: string, needUrl = false): boolean {
	if (!hasId(text, id)) return false;
	const u = /^url:[ \t]*(\S.*?)[ \t]*$/m.exec(frontMatter(text))?.[1];
	if (u === undefined) return !needUrl;
	return u.replace(/^(["'])(.*)\1$/, '$2') === url || u === JSON.stringify(url);
}

const hasText = (l: LinkwardenLink) => !!l.readable && l.readable !== 'unavailable';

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

const frontMatter = (text: string) => /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? '';

/** Does the note's front matter carry this article's id? */
export function hasId(text: string, id: number): boolean {
	return /^linkwarden_id:[ \t]*["']?([^"'\s]+)["']?[ \t]*$/m.exec(frontMatter(text))?.[1] === String(id);
}

/** Do notes from this template carry the id? ('' = built-in: yes.) Without it, the recorded path is all we have to know a note by. */
const writesId = (template: string) => !template || /^linkwarden_id:/m.test(frontMatter(template));

/** Is the file at the record's path still this article's note, and not another file that took its name? */
export function isStillOurs(text: string, rec: SyncedRecord, noteTemplate: string, id: number): boolean {
	return (!!rec.hash && hashText(text) === rec.hash) || hasId(text, id) || !writesId(noteTemplate);
}

const writesText = (template: string) => !template || /\{\{\s*content/.test(template);

/** Could replacing the note lose article text the server no longer has? Unknown for notes of older versions: then the user may insist. */
function textAtRisk(prev: SyncedRecord | undefined, noteTemplate: string, anyway: boolean): boolean {
	if (!writesText(noteTemplate)) return !!prev?.text && !anyway; // the text is from an earlier template
	return prev?.text ?? !anyway;
}
const INSIST = ' To replace it anyway, run the command again within a minute.';

/** A note that is gone gives up its path, so that the next file with that name is not taken for it. */
export function forgetLostPaths(synced: Record<string, SyncedRecord>, noteTemplate: string, isNote: (path: string) => boolean): void {
	if (writesId(noteTemplate)) for (const [k, r] of Object.entries(synced)) if (r.path && !isNote(r.path)) synced[k] = { ...r, path: '', was: r.path };
}

/** A note belongs to one article. `key` has just been found to own this one, so an older record that still points there is out of date. */
function claimer(synced: Record<string, SyncedRecord>): (path: string, key: string) => void {
	const owner = new Map(Object.entries(synced).filter(([, r]) => r.path).map(([k, r]) => [r.path, k]));
	return (path, key) => {
		const k = owner.get(path), r = k === undefined ? undefined : synced[k];
		if (k !== undefined && k !== key && r?.path === path) synced[k] = { ...r, path: '', was: undefined };
		owner.set(path, key);
	};
}

/** Back at its old place (it arrived late from another device)? Its text is what we wrote, or it carries this article's id. */
async function backAgain(prev: SyncedRecord, vault: VaultPort, ours: (text: string) => boolean): Promise<string | null> {
	if (!prev.was || !vault.isNote(prev.was)) return null;
	const text = await vault.read(prev.was);
	return ours(text) || (!!prev.hash && hashText(text) === prev.hash) ? prev.was : null;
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
	onCheckpoint?: () => Promise<void>, // called every 25 written notes, so an interrupted sync keeps its records
	cancelled?: () => boolean, // the plugin was switched off
	discardEditsIn?: string, // the user asked to replace this note, edits included; links must hold only its link
	discardAnyway = false, // also if we cannot tell whether article text is lost
	picturePort?: PicturePort
): Promise<SyncResult> {
	const r: SyncResult = { created: 0, updated: 0, skipped: 0, kept: 0, pictures: 0, picturesFailed: 0, errors: [] };
	const pictures = settings.savePictures && picturePort ? new PictureSaver(picturePort, cancelled) : null;
	const templated = settings.folder.includes('{{');
	const fixedFolder = templated ? '' : await vault.ensureFolder(settings.folder);
	const todo = discardEditsIn ? links : links.filter((l) => passesFilters(l, settings));
	r.skipped += links.length - todo.length;
	const key = outputKey(settings);
	const keep = settings.updateMode === 'create-once';
	let done = 0, written = 0, noAnswer = 0;
	forgetLostPaths(synced, settings.noteTemplate, (p) => vault.isNote(p));
	const claim = claimer(synced);
	for (const l of todo) {
		if (cancelled?.()) break;
		onProgress?.(++done, todo.length);
		try {
			const id = String(l.id), url = l.url ?? '', created = l.createdAt ?? '';
			let prev: SyncedRecord | undefined = synced[id];
			// Same id but another creation date: the user moved to another Linkwarden server. Leave the old note alone.
			const otherLink = !!prev?.created && !!created && prev.created !== created;
			if (otherLink) prev = undefined;
			const force = discardEditsIn !== undefined;
			if (force) {
				// Only a note that certainly belongs to this link: the one we recorded, or one with the same id and url.
				const text = await vault.read(discardEditsIn);
				if (!(prev?.created && prev.path === discardEditsIn && isStillOurs(text, prev, settings.noteTemplate, l.id)) && !ownsNote(text, l.id, url, true)) {
					throw new Error('this note does not belong to that link, so it was not changed');
				}
				prev = { ...prev, path: discardEditsIn, signature: '' };
			}
			if (prev && (!prev.path || !vault.isNote(prev.path))) {
				// Deleted or moved, maybe while Obsidian was closed (or the note has not arrived from another device yet).
				const found = await backAgain(prev, vault, (t) => ownsNote(t, l.id, url)) ?? vault.findNote?.(l.id, url, false);
				if (!found) { r.skipped++; continue; }
				prev = { ...prev, path: found, was: undefined };
				claim(found, id);
				synced[id] = prev;
			}
			if (prev && !prev.created && !force) {
				// A record from before 0.2.0. If the note's url contradicts, the user has moved to another server: leave the old note alone.
				const text = await vault.read(prev.path);
				if (hasId(text, l.id) && !ownsNote(text, l.id, url)) { r.skipped++; continue; }
			}
			// "Keep my note" still adds the article text once, if Linkwarden had not finished saving it when the note was created.
			const lateText = !!prev && prev.text === false && settings.includeContent && hasText(l);
			if (prev && keep && !lateText && !force) { r.skipped++; continue; }
			// Highlights don't change a link's updatedAt, so they are fetched for every link we may write.
			const hs = await source.highlights(l.id);
			if (settings.onlyWithHighlights && hs.length === 0 && !prev) { noAnswer = 0; r.skipped++; continue; }
			const sig = signature(l, hs, key);
			if (prev && !force) {
				if (prev.kept === sig) {
					// Left alone earlier because of edits. Go on only if the user has undone them.
					if (!prev.hash || hashText(await vault.read(prev.path)) !== prev.hash) { noAnswer = 0; r.skipped++; continue; }
				} else if (prev.signature === sig && prev.hash && !lateText) { noAnswer = 0; r.skipped++; continue; }
			}
			const html = settings.includeContent && hasText(l) ? await source.readableHtml(l.id) : '';
			noAnswer = 0;
			if (lateText && keep && !html && !force) { r.skipped++; continue; }
			const vars = linkVariables(l, hs, serverUrl, htmlToMd, settings.tagPrefix, html);
			if (prev && (force ? textAtRisk(prev, settings.noteTemplate, discardAnyway) : prev.text) && settings.includeContent && !html) {
				// The server has no article text any more (it is being saved again, or the site is gone): keep the text in the note.
				const old = plain(await vault.read(prev.path));
				if (!prev.at || hashText(old) !== prev.hash) {
					if (force) throw new Error('Linkwarden has no text for this article, and text in the note could be lost, so the note was not changed.' + (prev.text && writesText(settings.noteTemplate) ? '' : INSIST));
					r.skipped++;
					continue;
				}
				vars.content = samePictureLinks(old).slice(prev.at[0], prev.at[0] + prev.at[1]);
			}
			const render = (content: string, date = vars.synced_date ?? '') => noteText({ ...vars, content, synced_date: date }, settings.noteTemplate);
			const webContent = vars.content ?? '';
			const record = (path: string, text: string, content: string): SyncedRecord => {
				const rec: SyncedRecord = { path, signature: sig, hash: hashText(text), created };
				if (settings.includeContent) {
					rec.text = !!content;
					// Counted in the text with plain picture links, see samePictureLinks.
					const c = samePictureLinks(plain(noteText({ c: content }, '{{c}}'))), i = c ? samePictureLinks(plain(text)).indexOf(c) : -1;
					if (i >= 0) rec.at = [i, c.length];
				}
				return rec;
			};

			if (!prev) {
				const found = vault.findNote?.(l.id, url, otherLink); // e.g. after "Forget": the note may have been moved or renamed
				if (found) { prev = { path: found, signature: '' }; claim(found, id); }
			}
			if (cancelled?.()) break;
			let path = prev?.path ?? '';
			if (!prev) {
				const folder = templated ? await vault.ensureFolder(linkFolder(settings.folder, vars)) : fixedFolder;
				const want = joinPath(folder, noteFileName(vars, settings.fileNameTemplate));
				path = want;
				// Never overwrite a file we don't know: adopt it only if it is our note for this link (after "Forget"
				// or an interrupted sync), otherwise pick a free name.
				for (let n = 1; await vault.exists(path); n++) {
					if (ownsNote(await vault.read(path), l.id, url, otherLink)) {
						prev = { path, signature: '' };
						claim(path, id);
						break;
					}
					path = want.replace(/\.md$/, n === 1 ? ` (${l.id}).md` : ` (${l.id}-${n}).md`);
				}
			}
			if (!prev) {
				let content = pictures ? await pictures.localize(webContent, null) : webContent;
				let text = render(content);
				await vault.create(path, text);
				synced[id] = record(path, text, content);
				if (pictures) {
					// Only now, because Obsidian can place attachments next to a note only when the note is there.
					synced[id] = { ...record(path, text, content), signature: '' }; // interrupted: the next sync goes on
					content = await pictures.localize(webContent, path);
					if (cancelled?.()) { r.created++; break; }
					const before = hashText(text);
					text = render(content);
					if (hashText(text) === before || await vault.replace(path, text, before)) synced[id] = record(path, text, content);
					else synced[id] = { ...synced[id], kept: sig }; // the user was faster
				}
				r.created++;
			} else {
				const current = await vault.read(path);
				// First with the pictures that are here already: nothing is loaded for a note we leave alone.
				let content = pictures ? await pictures.localize(webContent, null) : webContent;
				let text = render(content);
				const same = hashText(current) === hashText(text), leave = keep && !lateText && !force;
				const looksOurs = (c: string) => sameText(current, render(c, '\u0001'), '\u0001');
				const untouched = same || force || (prev.hash ? hashText(current) === prev.hash : looksOurs(content) || looksOurs(webContent));
				if (pictures && untouched && !leave) {
					content = await pictures.localize(webContent, path);
					if (cancelled?.()) break;
					text = render(content);
				}
				if (hashText(current) === hashText(text)) { synced[id] = record(path, text, content); r.skipped++; continue; }
				if (leave || !untouched || !(await vault.replace(path, text, hashText(current)))) {
					// The user edited this note (or we can't tell): never overwrite it.
					const news = !keep && prev.signature !== sig;
					synced[id] = { ...prev, path, kept: sig, created };
					if (news) r.kept++; else r.skipped++;
					continue;
				}
				synced[id] = record(path, text, content);
				r.updated++;
			}
			if (onCheckpoint && ++written % 25 === 0) await onCheckpoint();
		} catch (err) {
			// Several links in a row without an answer, or a rejected token: the server is the problem, so stop. The records so far
			// are kept and the next sync goes on. A single failure can be that link's own.
			if (err instanceof LinkwardenError && (err.status === undefined || err.status === 401 || err.status === 200) && ++noAnswer >= 3) throw err;
			r.errors.push(`#${l.id} ${l.name}: ${(err as Error).message}`);
		}
	}
	r.pictures = pictures?.saved ?? 0;
	r.picturesFailed = pictures?.failed ?? 0;
	return r;
}
