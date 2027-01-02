// A small stand-in for Obsidian, so that main.ts runs in the tests: a vault in memory with events, and the web as a function.
// insensitive: a disk as on macOS and Windows, where "A.md" and "a.md" are the same file.
export class TAbstractFile { parent: TFolder | null = null; constructor(public vault: Vault, public path: string) {} get name() { return this.path.split('/').pop() as string; } }
export class TFile extends TAbstractFile { data: string | ArrayBuffer = ''; get extension() { return this.name.split('.').pop() as string; } get basename() { return this.name.replace(/\.\w+$/, ''); } }
export class TFolder extends TAbstractFile { get children() { return [...this.vault.all.values()].filter((f) => f.path !== this.path && f.path.replace(/\/?[^/]*$/, '') === this.path); } }
export const normalizePath = (p: string) => p.replace(/[\u00a0\u202f]/g, ' ').replace(/[\\/]+/g, '/').replace(/^\/+|\/+$/g, '').normalize('NFC') || '/';
type Handler = (...a: any[]) => void;
export class Vault {
	all = new Map<string, TAbstractFile>(); handlers: [string, Handler][] = []; root = new TFolder(this, ''); config: Record<string, unknown> = {}; log: string[] = [];
	beforeProcess: ((path: string) => void) | null = null;
	constructor(public insensitive = false) {}
	private twin(p: string) { return this.all.get(p) ?? (this.insensitive ? [...this.all.values()].find((f) => f.path.toLowerCase() === p.toLowerCase()) : undefined); }
	adapter = { exists: async (p: string) => !!this.twin(p) };
	on(n: string, f: Handler) { this.handlers.push([n, f]); return {}; }
	emit(n: string, ...a: any[]) { for (const [k, f] of this.handlers) if (k === n) f(...a); }
	getConfig(k: string) { return this.config[k]; }
	getRoot() { return this.root; }
	getAbstractFileByPath(p: string) { return p === '/' ? this.root : this.all.get(p) ?? null; }
	getFiles() { return [...this.all.values()].filter((f): f is TFile => f instanceof TFile); }
	getMarkdownFiles() { return this.getFiles().filter((f) => f.extension === 'md'); }
	async read(f: TFile) { return f.data as string; }
	async cachedRead(f: TFile) { return f.data as string; }
	private add(p: string, d: string | ArrayBuffer) {
		if (this.twin(p)) throw new Error('File already exists.');
		const dir = p.split('/').slice(0, -1).join('/'); if (dir && !(this.twin(dir) instanceof TFolder)) throw new Error('ENOENT: ' + p);
		if (new TextEncoder().encode(p.split('/').pop()).length > 255) throw new Error('ENAMETOOLONG: ' + p);
		const f = new TFile(this, p); f.data = d; this.all.set(p, f); this.log.push('create ' + p); return f;
	}
	async create(p: string, d: string) { return this.add(p, d); }
	async createBinary(p: string, d: ArrayBuffer) { return this.add(p, d); }
	async createFolder(p: string) { if (this.twin(p)) throw new Error('Folder already exists.'); this.all.set(p, new TFolder(this, p)); }
	async process(f: TFile, fn: (t: string) => string) { const g = this.beforeProcess; this.beforeProcess = null; g?.(f.path); if (!this.all.has(f.path)) throw new Error('ENOENT'); const old = f.data; f.data = fn(f.data as string); if (old !== f.data) this.log.push('write ' + f.path); return f.data; }
	async rename(f: TAbstractFile, to: string) {
		const t = this.twin(to); if (t && t !== f) throw new Error('Destination file already exists!');
		const from = f.path, inside = [...this.all.values()].filter((x) => x.path.startsWith(from + '/'));
		for (const x of [f, ...inside]) { const old = x.path; this.all.delete(old); x.path = to + old.slice(from.length); this.all.set(x.path, x); this.log.push(`rename ${old} -> ${x.path}`); this.emit('rename', x, old); }
	}
	async delete(f: TAbstractFile) { for (const x of [...this.all.values()]) if (x.path.startsWith(f.path + '/')) { this.all.delete(x.path); this.emit('delete', x); } this.all.delete(f.path); this.emit('delete', f); }
	// ---- for the tests: what happens while Obsidian is closed, or what the user types
	text(p: string): string | undefined { const f = this.all.get(p); return f instanceof TFile ? (f.data as string) : undefined; }
	put(p: string, t: string) { const d = p.split('/').slice(0, -1); d.forEach((_, i) => { const x = d.slice(0, i + 1).join('/'); if (!this.all.has(x)) this.all.set(x, new TFolder(this, x)); }); const f = (this.all.get(p) as TFile) ?? new TFile(this, p); f.data = t; this.all.set(p, f); }
	notes() { return this.getMarkdownFiles().map((f) => f.path).sort(); }
	file(p: string) { return this.all.get(p) as TAbstractFile; }
}
/** As Obsidian reads properties, for the few kinds of lines the tests use. An unquoted number is a number. */
function properties(t: string): Record<string, unknown> | undefined {
	const m = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(t); if (!m) return undefined; const o: Record<string, unknown> = {};
	for (const l of (m[1] as string).split(/\r?\n/)) { const x = /^([\w-]+):[ \t]*(.*?)[ \t]*$/.exec(l); if (!x) continue; const v = x[2] as string; try { o[x[1] as string] = v === '' ? null : /^["[{]/.test(v) ? JSON.parse(v) : /^-?\d[\d.]*(e\d+)?$/.test(v) ? Number(v) : v; } catch { return undefined; } }
	return o;
}
export class App {
	vault: Vault; active: TFile | null = null; stored: string | null = null; saves = 0;
	workspace: any = { getActiveFile: () => this.active, onLayoutReady: (f: () => void) => f(), getLeavesOfType: () => [], iterateAllLeaves: () => {}, getActiveViewOfType: () => null };
	metadataCache = { getFileCache: (f: TFile) => ({ frontmatter: properties(f.data as string) }) };
	fileManager = { renameFile: (f: TAbstractFile, to: string) => this.vault.rename(f, to), getAvailablePathForAttachment: async (n: string, note: string) => `${note.split('/').slice(0, -1).join('/')}/${n}`.replace(/^\//, '') };
	constructor(insensitive = false) { this.vault = new Vault(insensitive); }
}
export class Plugin {
	commands = new Map<string, any>();
	constructor(public app: App, public manifest: unknown = {}) {}
	addSettingTab() {} addRibbonIcon() {} registerEvent() {} registerInterval() {}
	addCommand(c: any) { this.commands.set(c.id, c); }
	async loadData() { return this.app.stored === null || this.app.stored === '' ? null : JSON.parse(this.app.stored); }
	async saveData(d: unknown) { this.app.stored = JSON.stringify(d); this.app.saves++; }
}
export const notices: string[] = [];
export class Notice { constructor(m: string) { notices.push(m); } setMessage() {} hide() {} }
export class Modal { titleEl: any = {}; contentEl: any = {}; constructor(public app: App) {} open() {} close() {} }
export class Setting {} export class PluginSettingTab { constructor(public app: App, public plugin: unknown) {} }
export class TextFileView {} export class MarkdownView extends TextFileView {}
export const requireApiVersion = () => true;
export const htmlToMarkdown = (h: string) => h.replace(/<br>/g, '\n\n').replace(/<img src="([^"]*)">/g, '![p]($1)').replace(/<[^>]+>/g, '').trim();
export const web: { answer: (q: any) => any } = { answer: () => ({ status: 404 }) };
export async function requestUrl(q: any) {
	const a = await web.answer(q), text = a.text ?? (a.json === undefined ? '' : JSON.stringify(a.json));
	return { status: a.status ?? 200, text, get json() { return JSON.parse(text); }, arrayBuffer: a.data ?? new TextEncoder().encode(text).buffer };
}
