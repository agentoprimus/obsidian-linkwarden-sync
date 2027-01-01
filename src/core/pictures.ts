// Pictures of a note saved in the vault. Independent of Obsidian; the same file is used in all three sync plugins.
//
// The file name ends in "-pic" and a code made from the picture's address, for example "harbour-pic0k3v9x2m1qa7fz.jpg". So the plugin
// knows its own pictures again wherever they are moved, the same picture is stored once, and no list has to be kept.
// The last three characters are a check on the code: a name somebody else chose is not taken for ours.
// The note links to the bare file name, which Obsidian finds in any folder.

/** cyrb53, as in hashText, always 11 characters */
function code(s: string): string {
	let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
	for (let i = 0; i < s.length; i++) {
		const c = s.charCodeAt(i);
		h1 = Math.imul(h1 ^ c, 2654435761);
		h2 = Math.imul(h2 ^ c, 1597334677);
	}
	h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
	h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
	return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36).padStart(11, '0');
}

const check = (c: string) => code(c).slice(-3);
const codeOf = (url: string) => { const c = code(url); return c + check(c); };
const TYPES = 'png|jpg|gif|webp|avif|svg|bmp';
const NAME = `[a-z0-9-]{0,60}-pic([0-9a-z]{14})\\.(?:${TYPES})`;

/** The code in a file name of ours, or null. */
export function pictureCode(fileName: string): string | null {
	const c = new RegExp(`-pic([0-9a-z]{14})\\.(?:${TYPES})$`).exec(fileName)?.[1];
	return c && check(c.slice(0, 11)) === c.slice(11) ? c : null;
}

/** When a picture or its folder is moved, Obsidian may write a path in front of the name or change the kind of link. That is not an edit
 * by the user, so both forms count as the same text. Only links to our files in the vault: no web address, no other name. */
const WIKI = new RegExp(`!\\[\\[(?:[^\\[\\]|\\n:]*/)?(${NAME})(?:\\|([^\\[\\]\\n]*))?\\]\\]`, 'g');
const MD = new RegExp('(!\\[(?:\\\\.|\\[[^\\[\\]\\n]{0,200}\\]|[^\\[\\]\\\\]){0,2000}\\]\\()' +
	`(?:<(?:[^<>\\n:]*/)?(${NAME})>|(?:(?:[^()<>\\s:]|\\([^()<>\\s:]*\\))*/)?(${NAME}))` + '((?:[ \\t]+(?:"(?:\\\\.|[^"\\\\\\n]){0,1000}"|\'(?:\\\\.|[^\'\\\\\\n]){0,1000}\'))?\\))', 'g');
export function samePictureLinks(text: string): string {
	if (!text.includes('-pic')) return text;
	return text
		.replace(WIKI, (all, file: string, _c, alt?: string) => (pictureCode(file) ? `![${alt ?? ''}](${file})` : all))
		.replace(MD, (all, start: string, a: string | undefined, _a, b: string | undefined, _b, end: string) => (pictureCode(a ?? b ?? '') ? start + (a ?? b) + end : all));
}

/** The same for a picture on the web and its file in the vault: to compare a note with what we would write, whatever was saved by then. */
export function sameEitherWay(text: string): string {
	const t = samePictureLinks(text);
	let out = '', pos = 0;
	for (const p of findPictures(t)) { out += t.slice(pos, p.from) + codeOf(p.url); pos = p.to; }
	return (out + t.slice(pos)).replace(new RegExp(NAME, 'g'), (all, c: string) => (pictureCode(all) ? c : all));
}

/** File type from the first bytes: addresses and servers are often wrong about it. null = not a picture. */
export function pictureType(data: ArrayBuffer): string | null {
	const b = new Uint8Array(data), at = (i: number, s: string) => [...s].every((c, k) => b[i + k] === c.charCodeAt(0));
	if (at(0, '\x89PNG\r\n\x1a\n')) return 'png';
	if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpg';
	if (at(0, 'GIF8')) return 'gif';
	if (at(0, 'RIFF') && at(8, 'WEBP')) return 'webp';
	if (at(4, 'ftypavif') || at(4, 'ftypavis')) return 'avif';
	if (at(0, 'BM') && b.length > 54) return 'bmp';
	let head = new TextDecoder().decode(b.subarray(0, 4096)).replace(/^\uFEFF/, '').trimStart();
	while (/^<(?:!--|\?xml|!DOCTYPE svg)/i.test(head)) {
		const end = head.startsWith('<!--') ? '-->' : '>', i = head.indexOf(end);
		if (i < 0) return null;
		head = head.slice(i + end.length).trimStart();
	}
	return /^<svg[\s>]/i.test(head) ? 'svg' : null;
}

const isHtml = (data: ArrayBuffer) => /^\uFEFF?\s*<(?:!doctype html|html)/i.test(new TextDecoder().decode(new Uint8Array(data, 0, Math.min(200, data.byteLength))));

/** "https://x.org/a/Harbour%20at%20night.jpg?w=800" -> "harbour-at-night-pic<code>" (without the type) */
export function pictureName(url: string): string {
	let base = '';
	try { base = decodeURIComponent(new URL(url).pathname.split('/').pop() ?? ''); } catch { /* a name is only for people */ }
	base = base.replace(/\.[a-z0-9]{2,5}$/i, '').normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40).replace(/^-+|-+$/g, '');
	return `${base || 'image'}-pic${codeOf(url)}`;
}

/** The parts of a Markdown text outside its properties and code blocks, as [from, to]. An unclosed block goes on to the end. */
function prose(text: string): [number, number][] {
	const parts: [number, number][] = [];
	let pos = 0, start = 0, fence = '', quoted = false, properties = /^---[ \t]*\r?\n/.test(text);
	while (pos < text.length) {
		const nl = text.indexOf('\n', pos), end = nl < 0 ? text.length : nl + 1, line = text.slice(pos, Math.min(end, pos + 300));
		if (properties) {
			if (pos > 0 && /^---[ \t]*\r?\n?$/.test(line)) { properties = false; start = end; }
		} else if (fence) {
			const close = /^[ \t>]*(`{3,}|~{3,})[ \t]*\r?\n?$/.exec(line)?.[1];
			if (quoted && !/^[ \t]*>/.test(line)) { fence = ''; start = pos; continue; } // the quote ended, and the code with it
			if (close && close[0] === fence[0] && close.length >= fence.length) { fence = ''; start = end; }
		} else {
			const m = /^([ \t>]*)(?:(?:[-*+]|\d+[.)])[ \t]+)*(`{3,}(?!.*`)|~{3,})/.exec(line);
			if (m) { parts.push([start, pos]); fence = m[2] as string; quoted = (m[1] as string).includes('>'); }
		}
		pos = end;
	}
	if (!fence && !properties) parts.push([start, text.length]);
	return parts;
}

/** Where the addresses of web pictures are in a Markdown text, outside code. */
export function findPictures(text: string): { from: number; to: number; url: string }[] {
	const found: { from: number; to: number; url: string }[] = [];
	for (const [a, b] of prose(text)) inProse(text.slice(a, b), a, found);
	return found;
}

function inProse(text: string, offset: number, found: { from: number; to: number; url: string }[]): void {
	// Escaped characters are stepped over; then code in a line, or a picture up to the opening bracket of its address.
	const re = /\\[\s\S]|`+|!\[(?:\\.|\[[^[\]\n]{0,200}\]|[^[\]\\]){0,2000}\]\(/g;
	for (let m = re.exec(text); m; m = re.exec(text)) {
		if (m[0][0] === '`') {
			// Code in a line ends at the next equally long row of backticks in the same paragraph. Without one it is no code.
			const ticks = /`+|\n[ \t]*\n/g;
			ticks.lastIndex = re.lastIndex;
			let t = ticks.exec(text);
			while (t && t[0][0] === '`' && t[0].length !== m[0].length) t = ticks.exec(text);
			if (t && t[0][0] === '`') re.lastIndex = ticks.lastIndex;
			continue;
		}
		if (!m[0].startsWith('![')) continue;
		let i = re.lastIndex, depth = 0;
		const angle = text[i] === '<';
		if (angle) i++;
		const from = i;
		for (; i < text.length; i++) {
			const c = text[i];
			if (c === '\\' && i + 1 < text.length) { i++; continue; }
			if (c === '\n' || (angle ? c === '>' : c === ' ' || c === '\t')) break;
			if (!angle && c === '(') depth++;
			if (!angle && c === ')' && depth-- === 0) break;
		}
		re.lastIndex = i;
		if (angle && text[i] !== '>') continue;
		const rest = /(?:[ \t]+(?:"(?:\\.|[^"\\\n]){0,1000}"|'(?:\\.|[^'\\\n]){0,1000}'))?[ \t]{0,20}\)/y;
		rest.lastIndex = angle ? i + 1 : i;
		if (!rest.test(text)) continue; // not a complete link
		const url = text.slice(from, i).replace(/\\([()<>\\_*])/g, '$1');
		if (!/^https?:\/\/[^\s/]/i.test(url)) continue;
		try { new URL(url); } catch { continue; }
		found.push({ from: offset + (angle ? from - 1 : from), to: offset + (angle ? i + 1 : i), url });
	}
}

/** An address in the home network or on this computer. Articles must not make the plugin call those. */
function isPrivate(host: string): boolean {
	const h = host.toLowerCase().replace(/\.$/, '');
	return !h.includes('.') || /\.(?:local|lan|home|internal|localhost|home\.arpa|ts\.net)$|^(?:.*\.)?(?:fritz\.box|speedport\.ip)$/.test(h) || h.startsWith('[') && /^\[(?:::|f[cde])/.test(h) ||
		/^(?:0|10|127|169\.254|192\.168|172\.(?:1[6-9]|2\d|3[01])|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])|198\.1[89])\.[\d.]+$/.test(h);
}

const hostOf = (url: string) => { try { return new URL(url).host; } catch { return ''; } };

export interface PicturePort {
	/** Name of a file in the vault that holds the picture with this code, wherever it is. */
	find(code: string): string | null;
	/** Load a web address. null = there is no such picture; 'later' = the site answered, but not now; an error = no answer. Must not send the user's login anywhere. */
	load(url: string): Promise<ArrayBuffer | null | 'later'>;
	/** Write a new file where the user keeps attachments of this note, never over another file. Returns its name. */
	save(fileName: string, data: ArrayBuffer, notePath: string): Promise<string>;
}

/** In a note's record while pictures are missing that may come later: number of tries, time of the last one. */
export type Pending = [number, number];
/** Is it time for another try? After one hour, then two more, and so on; five tries in all. */
export const isDue = (p: Pending | undefined, now = Date.now()) => !!p && p[0] < 5 && (now >= p[1] + p[0] * 3_600_000 || now < p[1]); // or the clock was wrong

const MAX_BYTES = 25 * 1024 * 1024;
const MIN_BYTES = 100; // smaller ones are counting pixels
const AT_ONCE = 4;
const PATIENCE = 120_000; // ms for the pictures of one note, and for sites without an answer in one sync

/** Saves the pictures of a note and links to the files. What can't be loaded keeps its web address. One instance per sync. */
export class PictureSaver {
	private hosts = new Map<string, { bad: number; good: number }>();
	private gone = new Set<string>(); // not there, or not a picture
	private saving: Promise<unknown> = Promise.resolve();
	private unknown = false;
	private wasted = 0;
	private tried = 0;
	private missing = 0;
	saved = 0;
	failed = 0;

	/** trusted: the user's own server, which may be in the home network. */
	constructor(private port: PicturePort, private trusted = '', private cancelled: () => boolean = () => false) {}

	/** The text with links to the pictures that are in the vault already. Loads nothing. */
	known(text: string): string {
		return this.link(text, (url) => this.port.find(codeOf(url)));
	}

	/** Loads what is missing. article: the address of the article, which may be in the home network too; null = not known now. */
	async localize(text: string, notePath: string, article: string | null = ''): Promise<string> {
		const urls = [...new Set(findPictures(text).map((p) => p.url))], names = new Map<string, string | null>();
		const until = Date.now() + PATIENCE, mayBePrivate = [hostOf(this.trusted), hostOf(article ?? '')];
		this.unknown = article === null;
		this.tried = this.missing = 0;
		const worker = async () => {
			for (let url = urls.shift(); url !== undefined; url = urls.shift()) names.set(url, await this.file(url, notePath, until, mayBePrivate));
		};
		await Promise.all(Array.from({ length: AT_ONCE }, worker));
		return this.link(text, (url) => names.get(url) ?? null);
	}

	/** After localize: what to remember in the note's record. */
	pending(before?: Pending): Pending | undefined {
		if (!this.missing) return undefined;
		return this.cancelled() || !this.tried ? before ?? [0, 0] : [(before?.[0] ?? 0) + 1, Date.now()];
	}

	private link(text: string, name: (url: string) => string | null): string {
		let out = '', pos = 0;
		for (const p of findPictures(text)) {
			const n = name(p.url);
			if (!n) continue;
			out += text.slice(pos, p.from) + n.replace(/[^\w.-]/gu, (c) => (/[()]/.test(c) ? '%' + c.charCodeAt(0).toString(16) : encodeURIComponent(c)));
			pos = p.to;
		}
		return out + text.slice(pos);
	}

	private async file(url: string, notePath: string, until: number, mayBePrivate: string[]): Promise<string | null> {
		const there = this.port.find(codeOf(url));
		if (there) return there;
		const { host, hostname } = new URL(url), h = this.hosts.get(host) ?? { bad: 0, good: 0 };
		this.hosts.set(host, h);
		if (this.gone.has(url)) { this.failed++; return null; }
		if (isPrivate(hostname) && !mayBePrivate.includes(host)) { this.failed++; if (this.unknown) this.missing++; return null; }
		if (this.cancelled() || Date.now() > until || this.wasted > PATIENCE || (h.bad >= 3 && h.bad * 10 > h.good)) { this.missing++; this.failed++; return null; }
		const start = Date.now();
		this.tried++;
		try {
			const data = await this.port.load(url);
			h.good++;
			if (data === 'later' || (data && isHtml(data))) { this.missing++; this.failed++; return null; } // a web page: perhaps the login page of a hotel
			if (data && data.byteLength < MIN_BYTES) return null;
			const type = data && data.byteLength <= MAX_BYTES ? pictureType(data) : null;
			if (!data || !type) { this.gone.add(url); this.failed++; return null; }
			if (this.cancelled()) { this.missing++; return null; }
			// Loaded side by side, but saved one after another: Obsidian fails if two files need the same new folder at once.
			const turn = this.saving.then(() => this.port.save(`${pictureName(url)}.${type}`, data, notePath));
			this.saving = turn.catch(() => undefined);
			const saved = await turn;
			this.saved++;
			return saved;
		} catch { // the note is worth more than the picture
			h.bad++;
			this.wasted += (Date.now() - start) / AT_ONCE;
			this.missing++;
			this.failed++;
			return null;
		}
	}
}
