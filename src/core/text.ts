// Pure text helpers: YAML-safe values, file-name sanitising, simple {{variable}} templates.

import { samePictureLinks } from './pictures';

/** Quote a scalar for YAML front matter so titles with ':', '#', quotes, etc. never break properties. */
export function yamlString(value: string): string {
	return JSON.stringify(value ?? '');
}

/** YAML flow list of quoted strings, e.g. ["a", "b: c"]. Empty list -> []. */
export function yamlList(values: string[]): string {
	return '[' + values.map(yamlString).join(', ') + ']';
}

/** Characters Obsidian/OSes reject or that break links in file names. */
const BAD_FILENAME = /[\\/:*?"<>|#^[\]]/g;

/** Cut to a number of UTF-8 bytes without splitting a character (file systems limit names to 255 bytes, not characters). */
function cutBytes(s: string, max: number): string {
	const enc = new TextEncoder();
	let out = '', n = 0;
	for (const ch of s) {
		n += enc.encode(ch).length;
		if (n > max) break;
		out += ch;
	}
	return out;
}

export function sanitizeFileName(name: string, maxLength = 120): string {
	let s = (name || '').normalize('NFC').replace(BAD_FILENAME, ' ').replace(/\p{Cc}/gu, ' ').replace(/\s+/g, ' ').trim();
	s = s.replace(/^[. ]+/, ''); // no hidden files
	if (s.length > maxLength) s = [...s].slice(0, maxLength).join('');
	s = cutBytes(s, 200).replace(/[. ]+$/, ''); // Windows drops trailing dots and spaces
	if (/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(s)) s += '_'; // reserved on Windows
	return s || 'Untitled';
}

/** Text as we compare it: line endings and trailing blank space don't count. */
export const plain = (s: string) => s.replace(/\r\n?/g, '\n').trimEnd();

/** Hash of a note's text (cyrb53), to notice whether the user changed it. Line endings and trailing blank space don't count. */
export function hashText(text: string): string {
	const s = samePictureLinks(plain(text));
	let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
	for (let i = 0; i < s.length; i++) {
		const c = s.charCodeAt(i);
		h1 = Math.imul(h1 ^ c, 2654435761);
		h2 = Math.imul(h2 ^ c, 1597334677);
	}
	h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
	h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
	return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

/** Same text apart from the number of blank lines (versions before 0.2.0 also collapsed them inside code blocks). */
export function sameText(a: string, b: string, date = ''): boolean {
	const n = (s: string) => samePictureLinks(plain(s)).replace(/\n{3,}/g, '\n\n');
	const x = n(a), y = n(b);
	if (x === y || !date) return x === y;
	// {{synced_date}} differs from day to day: any date may stand where today's date was rendered.
	const parts = y.split(date);
	let at = 0;
	for (const [i, part] of parts.entries()) {
		if (i > 0) { if (!/^\d{4}-\d\d-\d\d$/.test(x.slice(at, at + 10))) return false; at += 10; }
		if (!x.startsWith(part, at)) return false;
		at += part.length;
	}
	return at === x.length;
}

/** Replace {{name}} placeholders (spaces inside braces allowed). Unknown names become ''. */
export function renderTemplate(template: string, vars: Record<string, string>): string {
	return template.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_m, key: string) =>
		Object.prototype.hasOwnProperty.call(vars, key) ? (vars[key] ?? '') : ''
	);
}

/** 'YYYY-MM-DD' from an ISO date string; '' for missing/invalid. */
export function isoDate(value: string | null | undefined): string {
	if (!value) return '';
	const d = new Date(value);
	return isNaN(d.getTime()) ? '' : d.toISOString().slice(0, 10);
}

/** Normalise a user-entered server URL: add https:// if no scheme, strip trailing slashes and /api suffix. */
export function normalizeServerUrl(input: string): string {
	let s = (input || '').trim();
	if (!s) return '';
	if (!/^https?:\/\//i.test(s)) s = 'https://' + s;
	s = s.replace(/\/+$/, '').replace(/\/api$/i, '');
	return s;
}
