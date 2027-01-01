// Sync engine, independent of Obsidian: decides which links become / update notes.
import type { LinkwardenHighlight, LinkwardenLink } from './types';
import { linkVariables, noteFileName, noteText, type HtmlToMarkdown } from './note';
import { LinkwardenError } from './api';
import { findPictures, PictureSaver, sameEitherWay, samePictureLinks, isDue, type Pending, type PicturePort } from './pictures';
import { checkTail, joinOwn, splitOwn } from './own';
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
	savePictures?: boolean; // save the pictures of the notes in the vault
}

/** What the plugin remembers per synced link (kept in plugin data). Fields marked optional are missing in records written before 0.2.0. */
export interface SyncedRecord {
	path: string; // '' after the user deleted the note: never recreated
	was?: string; // where the note was when a sync did not find it: it may still arrive from another device
	signature: string; // link updatedAt + highlight ids/updatedAt + output settings: changes when any of them changes
	hash?: string; // hash of the text we last wrote; a different text on disk means the user edited the note
	created?: string; // the link's createdAt: after a move to another server the same id is a different link
	text?: boolean; // the note has the article text; false = it was wanted, but Linkwarden did not have it yet
	pics?: Pending; // pictures are missing that may come later
	kept?: string; // signature of the change we did not apply because the user edited the note
	unclear?: string; // hash of the whole note when we could not tell whose the text below ours is (goes with `kept`)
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
	pictures?: number; // saved in the vault
	picturesFailed?: number;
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
	return (!!rec.hash && !!splitOwn(text, rec.hash)) || hasId(text, id) || !writesId(noteTemplate);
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
	return ours(text) || (!!prev.hash && !!splitOwn(text, prev.hash)) ? prev.was : null;
}

/** Pictures that could not be loaded earlier: another try, unless the user has edited the note. null = the plugin was switched off. */
async function latePictures(rec: SyncedRecord, vault: VaultPort, pictures: PictureSaver, article: string | null, cancelled?: () => boolean): Promise<SyncedRecord | null> {
	const full = await vault.read(rec.path), own = splitOwn(full, rec.hash ?? '');
	if (!own) return { ...rec, pics: undefined };
	const old = own.ours;
	const text = await pictures.localize(old, rec.path, article);
	if (cancelled?.()) return null;
	stillThere(vault, rec.path);
	if (text !== old && !(await vault.replace(rec.path, joinOwn(text, own.tail), hashText(full)))) return splitOwn(await vault.read(rec.path), rec.hash ?? '') ? rec : { ...rec, pics: undefined }; // text added below meanwhile: again next time
	const now: SyncedRecord = { ...rec, hash: hashText(text), pics: pictures.pending(rec.pics) };
	if (rec.at) {
		// With a line break in front, a leading --- is not taken for the note's properties.
		const c = pictures.known('\n' + samePictureLinks(plain(old)).slice(rec.at[0], rec.at[0] + rec.at[1])).slice(1), i = samePictureLinks(plain(text)).indexOf(c);
		now.at = i >= 0 ? [i, c.length] : undefined;
	}
	return now;
}

function stillThere(vault: VaultPort, path: string): void {
	if (!vault.isNote(path)) throw new Error('the note was moved or deleted while its pictures were loaded; the next sync goes on');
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
	const r: SyncResult = { created: 0, updated: 0, skipped: 0, kept: 0, errors: [] };
	const pictures = settings.savePictures && picturePort ? new PictureSaver(picturePort, serverUrl, cancelled) : null;
	const seen = new Set<string>();
	const sameNote = (a: string, b: string, date: string) => (pictures ? sameText(sameEitherWay(a), sameEitherWay(b), date) : sameText(a, b, date));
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
			seen.add(id);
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
			if (prev?.hash && pictures && !force && isDue(prev.pics)) {
				const now = await latePictures(prev, vault, pictures, url, cancelled);
				if (!now) break;
				prev = synced[id] = now;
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
					const now = await vault.read(prev.path);
					if (!prev.hash || prev.unclear === hashText(now) || !splitOwn(now, prev.hash)) { noAnswer = 0; r.skipped++; continue; }
				} else if (prev.signature === sig && prev.hash && !lateText) { noAnswer = 0; r.skipped++; continue; }
			}
			const html = settings.includeContent && hasText(l) ? await source.readableHtml(l.id) : '';
			noAnswer = 0;
			if (lateText && keep && !html && !force) { r.skipped++; continue; }
			const vars = linkVariables(l, hs, serverUrl, htmlToMd, settings.tagPrefix, html);
			if (prev && (force ? textAtRisk(prev, settings.noteTemplate, discardAnyway) : prev.text) && settings.includeContent && !html) {
				// The server has no article text any more (it is being saved again, or the site is gone): keep the text in the note.
				const whole = await vault.read(prev.path), old = plain(splitOwn(whole, prev.hash ?? '')?.ours ?? whole);
				if (!prev.at || hashText(old) !== prev.hash) {
					if (force) throw new Error('Linkwarden has no text for this article, and text in the note could be lost, so the note was not changed.' + (prev.text && writesText(settings.noteTemplate) ? '' : INSIST));
					r.skipped++;
					continue;
				}
				vars.content = samePictureLinks(old).slice(prev.at[0], prev.at[0] + prev.at[1]);
			}
			const known = (t: string) => (pictures ? pictures.known(t) : t);
			let text = known(noteText(vars, settings.noteTemplate)); // with the pictures that are here already
			const record = (path: string): SyncedRecord => {
				const rec: SyncedRecord = { path, signature: sig, hash: hashText(text), created };
				if (settings.includeContent) {
					rec.text = !!vars.content;
					// Counted in the text with plain picture links, see samePictureLinks.
					const c = samePictureLinks(known('\n' + plain(noteText({ c: vars.content ?? '' }, '{{c}}'))).slice(1)), i = c ? samePictureLinks(plain(text)).indexOf(c) : -1;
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
				await vault.create(path, text);
				synced[id] = record(path);
				if (pictures) {
					// Only now, because Obsidian can place attachments next to a note only when the note is there.
					synced[id] = { ...record(path), pics: [0, 0] }; // interrupted: the next sync goes on
					const full = await pictures.localize(text, path, url);
					if (cancelled?.()) { r.created++; break; }
					stillThere(vault, path);
					if (full === text || await vault.replace(path, full, hashText(text))) { text = full; synced[id] = { ...record(path), pics: pictures.pending() }; }
					else if (splitOwn(await vault.read(path), hashText(text))) synced[id] = { ...record(path), pics: [0, 0] }; // text added below meanwhile: the next sync goes on
					else synced[id] = { ...record(path), kept: sig }; // the user was faster
				}
				r.created++;
			} else {
				const current = await vault.read(path);
				const same = hashText(current) === hashText(text), leave = keep && !lateText && !force;
				// Text the user added below ours stays there; changes in our part mean: leave the note alone.
				let own = same || force || !prev.hash ? null : splitOwn(current, prev.hash);
				const unclear = !!own && !(own = checkTail(own, text));
				// Another device has written what we would write now, and the user added something below it.
				if (!own && !same && !force) own = splitOwn(current, hashText(text));
				const untouched = same || force || !!own || (prev.hash ? false : sameNote(current, noteText({ ...vars, synced_date: '\u0001' }, settings.noteTemplate), '\u0001'));
				let pics = prev.pics;
				if (pictures && untouched && !leave) {
					text = await pictures.localize(text, path, url);
					if (cancelled?.()) break;
					stillThere(vault, path);
					pics = pictures.pending();
				}
				if (hashText(own?.ours ?? current) === hashText(text)) {
					const found = !prev.hash && leave && !!pictures && findPictures(text).length > 0;
					synced[id] = { ...record(path), pics: found ? [0, 0] : pics };
					if (found) seen.delete(id);
					r.skipped++;
					continue;
				}
				if (leave && untouched && !prev.hash && pictures && findPictures(current).length) {
					// The record was lost, for example because the app was closed during a sync: pictures may still be missing.
					synced[id] = { ...record(path), hash: hashText(current), at: undefined, pics: [0, 0] };
					seen.delete(id); // in the last pass
					r.skipped++;
					continue;
				}
				if (leave || !untouched || !(await vault.replace(path, joinOwn(text, own?.tail ?? ''), hashText(current)))) {
					// The user edited this note (or we can't tell): never overwrite it.
					const news = !keep && prev.signature !== sig && prev.kept !== sig; // reported once
					synced[id] = { ...prev, path, kept: sig, created, unclear: unclear ? hashText(current) : undefined };
					if (news) r.kept++; else r.skipped++;
					continue;
				}
				synced[id] = { ...record(path), pics };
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
	// Pictures of notes whose article was not in the list this time, for example because it is no longer starred.
	if (pictures && discardEditsIn === undefined) for (const id of Object.keys(synced)) {
		if (cancelled?.()) break;
		const rec = synced[id];
		if (!rec || seen.has(id) || !rec.hash || !rec.path || !isDue(rec.pics) || !vault.isNote(rec.path)) continue;
		try {
			const now = await latePictures(rec, vault, pictures, null, cancelled);
			if (now && synced[id] === rec) synced[id] = now; // not over a newer record from another device
		} catch (err) { r.errors.push(`${rec.path}: ${(err as Error).message}`); }
	}
	r.pictures = pictures?.saved;
	r.picturesFailed = pictures?.failed;
	return r;
}
