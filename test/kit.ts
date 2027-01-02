// Runs the whole plugin (main.ts too) against a vault in memory and a made-up server.
import { execFileSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { api, type Article } from './server';
(globalThis as any).window ??= globalThis;
const out = resolve(`.test/main-${process.pid}.mjs`);
execFileSync(resolve('node_modules/.bin/esbuild'), ['test/entry.ts', '--bundle', '--platform=node', '--format=esm', '--alias:obsidian=./test/obsidian.ts', `--outfile=${out}`, '--log-level=warning']);
const { SyncPlugin, App, MarkdownView, notices, web } = (await import(pathToFileURL(out).href)) as any;
rmSync(out);
export { MarkdownView, notices, web };

export const PNG = (() => { const b = new Uint8Array(200); b.set([0x89, 80, 78, 71, 13, 10, 26, 10]); return b.buffer; })();
export const article = (id: number, o: Partial<Article> = {}): Article => ({ id, n: 1, title: 'T', url: `https://e.com/${id}`, html: 'text ' + id, tags: [], quotes: [], archived: false, created: '2026-12-01T10:00:00', ...o });
const quiet = console.error;

export class Desk {
	app: any; plugin: any; web: Record<string, ArrayBuffer | 'down'> = {}; calls: string[] = []; before: ((q: any) => any) | null = null;
	constructor(public articles: Article[], public set: Record<string, unknown> = {}, public insensitive = false) { this.app = new App(insensitive); }
	get v() { return this.app.vault; }
	get rec() { return this.plugin.settings.synced; }
	/** Starts the plugin; a second time: as after closing Obsidian. */
	async open() { this.v.handlers.length = 0; this.app.stored ??= JSON.stringify({ ...api.settings, updateMode: 'update', synced: {}, ...this.set }); this.plugin = new SyncPlugin(this.app); await this.plugin.onload(); return this; }
	async change(set: Record<string, unknown>) { Object.assign(this.plugin.settings, set); await this.plugin.saveSettings(); }
	answer = async (q: any) => { this.calls.push(q.url); const x = await this.before?.(q); if (x) return x; if (q.url in this.web) { const a = this.web[q.url]; if (a === 'down') throw new Error('down'); return { status: 200, data: a }; } return q.url.startsWith(api.server) ? api.answer(q, this.articles) : { status: 404 }; };
	/** One sync; returns what the plugin says at its end. */
	async sync(discard?: { id: number; path: string }): Promise<string> {
		web.answer = this.answer; console.error = () => {}; notices.length = 0;
		try { await this.plugin.sync(false, discard && { id: api.fullId(discard.id), path: discard.path }); } finally { console.error = quiet; }
		return notices.at(-1) ?? '';
	}
	/** The user types at the end of a note / somewhere inside it. */
	below(p: string, t: string) { this.v.put(p, this.v.text(p) + t); }
	inside(p: string, t: string) { this.v.put(p, (this.v.text(p) as string).replace(/\n---\n/, (m) => m + t + '\n')); }
}
export const desk = (articles: Article[], set: Record<string, unknown> = {}, insensitive = false) => new Desk(articles, set, insensitive).open();
export { api, type Article };
