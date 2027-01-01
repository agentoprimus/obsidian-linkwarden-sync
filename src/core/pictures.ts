// Pictures of an article saved in the vault. Independent of Obsidian; the same file is used in all three sync plugins.
//
// The file name ends in "-pic" and a code made from the picture's address, for example "harbour-pic0k3v9x2m1qa.jpg". So the plugin
// knows its own pictures again wherever they are moved, the same picture is stored once, and nothing has to be remembered.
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

const TYPES = 'png|jpg|gif|webp|avif|svg|bmp';

/** The code in a file name of ours, or null. */
export function pictureCode(fileName: string): string | null {
	return new RegExp(`-pic([0-9a-z]{11})\\.(?:${TYPES})$`).exec(fileName)?.[1] ?? null;
}

/** When a picture or its folder is moved, Obsidian may write a path in front of the name or change the kind of link. That is not an edit
 * by the user, so both forms count as the same text. Text without our pictures is returned as it is. */
export function samePictureLinks(text: string): string {
	if (!text.includes('-pic')) return text;
	const name = `[a-z0-9-]*-pic[0-9a-z]{11}\\.(?:${TYPES})`;
	return text
		.replace(new RegExp(`!\\[\\[(?:[^\\[\\]|\\n]*/)?(${name})(?:\\|([^\\[\\]\\n]*))?\\]\\]`, 'g'), (_m, file: string, alt?: string) => `![${alt ?? ''}](${file})`)
		.replace(new RegExp(`(!\\[(?:\\\\.|\\[[^\\[\\]\\n]{0,200}\\]|[^\\[\\]\\\\]){0,2000}\\]\\()<?(?:[^()<>\\n]*/)?(${name})>?\\)`, 'g'), '$1$2)');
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
	const head = new TextDecoder().decode(b.subarray(0, 1024));
	return /^\uFEFF?\s*(?:<\?xml[^>]*>\s*)?(?:<!--[\s\S]*?-->\s*)*(?:<!DOCTYPE svg[^>]*>\s*)?<svg[\s>]/i.test(head) ? 'svg' : null;
}

/** "https://x.org/a/Harbour%20at%20night.jpg?w=800" -> "harbour-at-night-pic<code>" (without the type) */
export function pictureName(url: string): string {
	let base = '';
	try { base = decodeURIComponent(new URL(url).pathname.split('/').pop() ?? ''); } catch { /* a name is only for people */ }
	base = base.replace(/\.[a-z0-9]{2,5}$/i, '').normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 40).replace(/^-+|-+$/g, '');
	return `${base || 'image'}-pic${code(url)}`;
}

/** Where the addresses of web pictures are in a Markdown text, outside code. */
export function findPictures(text: string): { from: number; to: number; url: string }[] {
	const found: { from: number; to: number; url: string }[] = [];
	// Code blocks and escaped characters are stepped over; then code in a line, or a picture up to the opening bracket of its address.
	const re = /^[ \t>]*(?:[-*+][ \t]+|\d+[.)][ \t]+)?(`{3,}|~{3,})[^\n`]*\n(?:[\s\S]*?\n)??[ \t>]*\1[`~]*[ \t]*$|\\[\s\S]|`+|!\[(?:\\.|\[[^[\]\n]{0,200}\]|[^[\]\\]){0,2000}\]\(/gm;
	for (let m = re.exec(text); m; m = re.exec(text)) {
		if (m[0][0] === '`' && !m[1]) {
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
			if (c === '\n' || (angle ? c === '>' : c === ' ')) break;
			if (!angle && c === '(') depth++;
			if (!angle && c === ')' && depth-- === 0) break;
		}
		const url = text.slice(from, i).replace(/\\([()<>\\_*])/g, '$1');
		if (/^https?:\/\/[^\s/]/i.test(url)) found.push({ from: angle ? from - 1 : from, to: angle ? i + 1 : i, url });
		re.lastIndex = i;
	}
	return found;
}

export interface PicturePort {
	/** Name of a file in the vault that holds the picture with this code, wherever it is. */
	find(code: string): string | null;
	/** Load a web address; null = not available. Must not send the user's login anywhere. */
	load(url: string): Promise<ArrayBuffer | null>;
	/** Write a new file where the user keeps attachments of this note, never over another file. Returns its name. */
	save(fileName: string, data: ArrayBuffer, notePath: string): Promise<string>;
}

const MAX_BYTES = 25 * 1024 * 1024;
const MIN_BYTES = 100; // smaller ones are counting pixels

/** Saves the pictures of a text and links to the files. What can't be loaded keeps its web address. One instance per sync. */
export class PictureSaver {
	private failures = new Map<string, number>(); // hosts that did not answer
	saved = 0;
	failed = 0;

	constructor(private port: PicturePort, private cancelled: () => boolean = () => false) {}

	/** notePath null: link only to pictures that are in the vault already, load nothing. */
	async localize(text: string, notePath: string | null): Promise<string> {
		const names = new Map<string, string | null>();
		let out = '', pos = 0;
		for (const p of findPictures(text)) {
			if (!names.has(p.url)) names.set(p.url, notePath === null ? this.port.find(pictureCode(pictureName(p.url) + '.png') as string) : await this.file(p.url, notePath));
			const name = names.get(p.url);
			if (!name) continue;
			out += text.slice(pos, p.from) + name.replace(/[^\w.-]/gu, (c) => (/[()]/.test(c) ? '%' + c.charCodeAt(0).toString(16) : encodeURIComponent(c)));
			pos = p.to;
		}
		return out + text.slice(pos);
	}

	private async file(url: string, notePath: string): Promise<string | null> {
		const name = pictureName(url);
		const there = this.port.find(pictureCode(name + '.png') as string);
		if (there) return there;
		if (this.cancelled()) return null;
		const host = new URL(url).host;
		if ((this.failures.get(host) ?? 0) >= 3) { this.failed++; return null; }
		let data: ArrayBuffer | null = null;
		try {
			data = await this.port.load(url);
			this.failures.delete(host);
		} catch { this.failures.set(host, (this.failures.get(host) ?? 0) + 1); }
		if (data && data.byteLength < MIN_BYTES) return null;
		const type = data && data.byteLength <= MAX_BYTES ? pictureType(data) : null;
		if (!data || !type) { this.failed++; return null; }
		if (this.cancelled()) return null;
		try {
			const saved = await this.port.save(`${name}.${type}`, data, notePath);
			this.saved++;
			return saved;
		} catch { this.failed++; return null; } // the note is worth more than the picture
	}
}
