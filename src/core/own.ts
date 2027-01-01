// What the user writes below a note stays theirs: the plugin updates its own part and puts their text back under it.
// Nothing is marked in the note. Our part is found by its hash: it is the beginning of the note, up to a line end, that we wrote.
import { pictureCode, samePictureLinks, sameEitherWay } from './pictures';
import { hashText, plain } from './text';

export interface Own {
	ours: string; // the part we wrote
	tail: string; // everything after it, '' if the user added nothing
}

/** Our part of the note and what the user added below it. null: our part was changed too. */
export function splitOwn(full: string, hash: string): Own | null {
	if (hashText(full) === hash) return { ours: full, tail: '' };
	if (hashText('') === hash) return { ours: '', tail: full }; // for example a template with highlights only, and there were none
	const s = samePictureLinks(full.replace(/\r\n?/g, '\n'));
	// The hash of every beginning that ends with a line, in one go (the same sum as hashText, which confirms the hit).
	let h1 = 0xdeadbeef, h2 = 0x41c6ce57, a = h1, b = h2, lines = 0, news = false;
	for (let i = 0; i < s.length; i++) {
		const c = s.charCodeAt(i);
		if (c === 10) {
			lines++;
			if (news) {
				news = false;
				let x = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
				const y = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(x ^ (x >>> 13), 3266489909);
				x = x >>> 0;
				if ((4294967296 * (2097151 & y) + x).toString(36) === hash) {
					const at = lineEnd(full, lines), ours = full.slice(0, at);
					if (hashText(ours) === hash) return tableRow(full.slice(at)) && tableRow(ours.slice(ours.lastIndexOf('\n', ours.length - 2) + 1)) ? null : { ours, tail: full.slice(at) }; // a row added to our table is a change in our part
				}
			}
		}
		h1 = Math.imul(h1 ^ c, 2654435761);
		h2 = Math.imul(h2 ^ c, 1597334677);
		if (!/\s/.test(s.charAt(i))) { a = h1; b = h2; news = true; } // trailing blank space doesn't count
	}
	return null;
}

const tableRow = (text: string) => /^[ \t]*\|/.test(text);

/** Where line n (from 1) ends, its line break included. */
function lineEnd(text: string, n: number): number {
	const re = /\r\n?|\n/g;
	while (n-- > 0) re.exec(text);
	return re.lastIndex;
}

/** Lines that can tell whose text it is: with a letter or digit; a date counts as any date ({{synced_date}}). */
const telling = (text: string) => text.split('\n').map((l) => l.trim().replace(/\d{4}-\d\d-\d\d/g, '0000-00-00')).filter((l) => /[\p{L}\p{N}]/u.test(l));
const BLOCK = 16;

/** Does `text` share a longer passage (from about 30 characters, blank space and web addresses left out) with `now` that `before` does not have? */
function sharesPassage(text: string, now: string, before: string): boolean {
	const bare = (t: string) => t.replace(/\bhttps?:\/\/[^\s<>()[\]]+/g, '\u0002').replace(/\s+/g, ''), t = bare(text), n = bare(now), b = bare(before);
	const blocks = new Set<string>(), old = new Set<string>();
	for (let i = 0; i + BLOCK <= n.length; i += BLOCK) blocks.add(n.slice(i, i + BLOCK));
	for (let i = 0; i + BLOCK <= t.length; i++) {
		const x = t.slice(i, i + BLOCK);
		if (!blocks.has(x) || old.has(x)) continue;
		if (!b.includes(x) || old.size > 2000) return true; // so much of the old text below it: also unclear
		old.add(x);
	}
	return false;
}

/** The words of a line; for writing without spaces its pairs of characters. */
function words(line: string): Set<string> {
	const l = line.toLowerCase().replace(/0000-00-00/g, ' ').replace(/\bhttps?:\/\/[^\s<>()[\]]+/g, ' ');
	if (/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Thai}]/u.test(l)) { const c = [...l.replace(/[^\p{L}\p{N}]/gu, '')]; return new Set(c.slice(1).map((x, i) => (c[i] ?? '') + x)); }
	return new Set(l.match(/[\p{L}\p{N}]+/gu) ?? []);
}

/** Is this line, the first of the tail, an edited form of one of the first new lines: about as long, and half of the words the same (two at least)?
 * Only the first: a text of ours that stands below begins there, and if it is changed further down, its first line is still the same. */
function editedLine(line: string, fresh: string[]): boolean {
	const t = words(line);
	return t.size >= 2 && fresh.map(words).some((w) => {
		const most = Math.max(t.size, w.size);
		if (Math.min(t.size, w.size) * 2 < most) return false;
		let same = 0;
		for (const x of t) if (w.has(x)) same++;
		return same >= 2 && same * 2 >= most;
	});
}

/**
 * Is the tail really the user's? Our record can be older than the note (another device wrote it, or the app was closed before the
 * record was saved); then the tail can be something we wrote ourselves, and keeping it would double it.
 * The whole note is the beginning of what we write now: all of it is ours. The tail has something from the new text that our old
 * part does not have: unclear, null.
 */
export function checkTail(own: Own, newText: string): Own | null {
	if (!own.tail.trim()) return own;
	const full = own.ours + own.tail, was = sameEitherWay(plain(full)), now = sameEitherWay(plain(newText));
	if (now === was || now.startsWith(was + '\n')) return { ours: full, tail: '' };
	const before = sameEitherWay(plain(own.ours)), tail = sameEitherWay(plain(own.tail));
	const old = new Set(telling(before)), fresh = new Set(telling(now).filter((l) => !old.has(l)));
	const pictures = (t: string) => new Set((t.match(/[0-9a-z]+/g) ?? []).filter((c) => c.length === 14 && pictureCode(`-pic${c}.png`))), seen = pictures(before), news = pictures(now); // by their codes, see sameEitherWay
	return telling(tail).some((l) => fresh.has(l)) || editedLine(telling(tail)[0] ?? '', telling(now.replace(/^---\n[\s\S]*?\n---\n/, '')).filter((l) => !old.has(l)).slice(0, 3)) || sharesPassage(tail, now, before)
		|| [...pictures(tail)].some((u) => news.has(u) && !seen.has(u)) ? null : own;
}

/** Our new text with the user's text below it, an empty line between them. */
export function joinOwn(text: string, tail: string): string {
	if (!tail.trim()) return text;
	if (!text.trim()) return tail;
	return text.trimEnd() + (/^[ \t]*(\r\n?|\n)/.test(tail) ? '\n' : '\n\n') + tail;
}
