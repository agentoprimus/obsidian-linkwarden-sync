// Pure text helpers: YAML-safe values, file-name sanitising, simple {{variable}} templates.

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

export function sanitizeFileName(name: string, maxLength = 120): string {
	let s = (name || '').replace(BAD_FILENAME, ' ').replace(/\s+/g, ' ').trim();
	s = s.replace(/^\.+/, '').trim(); // no hidden files
	if (s.length > maxLength) s = s.slice(0, maxLength).trim();
	return s || 'Untitled';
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
