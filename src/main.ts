import { htmlToMarkdown, normalizePath, Notice, Plugin, requestUrl, TFile } from 'obsidian';
import { LinkwardenClient, LinkwardenError } from './core/api';
import { parseList, syncLinks, type VaultPort } from './core/sync';
import type { HttpFn } from './core/types';
import { DEFAULT_SETTINGS, LinkwardenSettingTab, type PluginSettings } from './settings';

export default class LinkwardenSyncPlugin extends Plugin {
	settings: PluginSettings = { ...DEFAULT_SETTINGS };
	private running = false;
	private autoSyncTimer: number | null = null;
	private lastQuietError = ''; // background syncs show the same error once, not every interval

	async onload() {
		await this.loadSettings();
		this.addSettingTab(new LinkwardenSettingTab(this.app, this));
		this.addCommand({ id: 'sync', name: 'Sync links', callback: () => this.sync() });
		this.addRibbonIcon('link', 'Sync Linkwarden links', () => this.sync());
		this.addCommand({ id: 'open-current', name: 'Open this link in Linkwarden', checkCallback: (checking) => {
			const id = this.activeLinkId();
			if (id === null || !this.settings.serverUrl) return false;
			if (!checking) window.open(`${this.settings.serverUrl}/links/${id}`);
			return true;
		} });
		if (this.settings.syncOnStartup) {
			this.app.workspace.onLayoutReady(() => { void this.sync(true); });
		}
		// Keep track of notes the user moves, renames or deletes, so a sync never recreates them at the old path.
		// Folders too: a moved folder moves the paths of all synced notes inside it.
		this.registerEvent(this.app.vault.on('rename', (f, oldPath) => {
			let changed = false;
			for (const r of Object.values(this.settings.synced)) {
				if (r.path === oldPath) { r.path = f.path; changed = true; }
				else if (r.path.startsWith(oldPath + '/')) { r.path = f.path + r.path.slice(oldPath.length); changed = true; }
			}
			if (changed) void this.saveSettings();
		}));
		this.registerEvent(this.app.vault.on('delete', (f) => {
			let changed = false;
			for (const r of Object.values(this.settings.synced)) {
				if (r.path && (r.path === f.path || r.path.startsWith(f.path + '/'))) { r.path = ''; changed = true; }
			}
			if (changed) void this.saveSettings();
		}));
		this.scheduleAutoSync();
	}

	/** (Re)start the periodic background sync; 0 minutes = off. */
	scheduleAutoSync() {
		if (this.autoSyncTimer !== null) window.clearInterval(this.autoSyncTimer);
		this.autoSyncTimer = null;
		const min = this.settings.autoSyncMinutes;
		if (min > 0) {
			this.autoSyncTimer = window.setInterval(() => { if (!this.running) void this.sync(true); }, min * 60_000);
			this.registerInterval(this.autoSyncTimer);
		}
	}

	async loadSettings() {
		const data = (await this.loadData()) as Partial<PluginSettings> | null;
		this.settings = Object.assign({}, DEFAULT_SETTINGS, data ?? {});
		this.settings.synced ??= {};
	}

	async saveSettings() {
		await this.saveData(this.settings);
	}

	private http: HttpFn = async (req) => {
		const res = await requestUrl({
			url: req.url, method: req.method, headers: req.headers, body: req.body, contentType: req.contentType, throw: false,
		});
		let json: unknown = null;
		try { json = res.json; } catch { /* non-JSON body */ }
		return { status: res.status, json };
	};

	private client(): LinkwardenClient {
		return new LinkwardenClient(this.http, this.settings.serverUrl, this.settings.token);
	}

	async testConnection() {
		try {
			await this.client().test();
			new Notice('Linkwarden: connected.');
		} catch (e) {
			new Notice('Linkwarden: ' + (e as Error).message, 10000);
		}
	}

	private vaultPort(): VaultPort {
		const vault = this.app.vault;
		return {
			ensureFolder: async (p) => {
				const path = normalizePath(p || '/');
				if (path === '/' || vault.getAbstractFileByPath(path)) return;
				let cur = '';
				for (const seg of path.split('/')) {
					cur = cur ? `${cur}/${seg}` : seg;
					if (!vault.getAbstractFileByPath(cur)) await vault.createFolder(cur);
				}
			},
			exists: async (p) => !!vault.getAbstractFileByPath(normalizePath(p)),
			findNote: (id) => {
				for (const f of vault.getMarkdownFiles()) {
					const v = this.app.metadataCache.getFileCache(f)?.frontmatter?.linkwarden_id as unknown;
					if (v !== undefined && Number(v) === id) return f.path;
				}
				return null;
			},
			read: async (p) => {
				const f = vault.getAbstractFileByPath(normalizePath(p));
				return f instanceof TFile ? vault.cachedRead(f) : '';
			},
			write: async (p, text) => {
				const path = normalizePath(p);
				const f = vault.getAbstractFileByPath(path);
				if (f instanceof TFile) await vault.process(f, () => text);
				else await vault.create(path, text);
			},
		};
	}

	private async noteTemplate(): Promise<string> {
		const p = this.settings.noteTemplateFile;
		if (!p) return '';
		const f = this.app.vault.getAbstractFileByPath(normalizePath(p.endsWith('.md') ? p : p + '.md'));
		if (f instanceof TFile) return this.app.vault.read(f);
		new Notice(`Linkwarden: template file "${p}" not found, using the built-in template.`);
		return '';
	}

	/** linkwarden_id from the active note's front matter, or from the plugin's synced map. */
	private activeLinkId(): number | null {
		const f = this.app.workspace.getActiveFile();
		if (!f) return null;
		const fm = this.app.metadataCache.getFileCache(f)?.frontmatter;
		const fromFm = Number(fm?.linkwarden_id);
		if (Number.isInteger(fromFm) && fromFm > 0) return fromFm;
		const hit = Object.entries(this.settings.synced).find(([, r]) => r.path === f.path);
		return hit ? Number(hit[0]) : null;
	}

	/** Save progress during a long sync, at most every 30 s: Obsidian empties data.json before rewriting it, so if the app is
	 * killed at that moment the settings are lost. Frequent saves would make that likely. */
	private lastCheckpoint = 0;
	private async checkpoint() {
		if (Date.now() - this.lastCheckpoint < 30000) return;
		this.lastCheckpoint = Date.now();
		await this.saveSettings();
	}

	async sync(quiet = false) {
		if (this.running) { if (!quiet) new Notice('Linkwarden: a sync is already running.'); return; }
		this.running = true;
		this.lastCheckpoint = Date.now();
		const s = this.settings;
		const notice = quiet ? null : new Notice('Linkwarden: syncing…', 0);
		try {
			const client = this.client();
			const links = await client.listLinks({ onPage: (_p, n) => notice?.setMessage(`Linkwarden: fetched ${n} links…`) });
			const r = await syncLinks(links, {
				folder: s.folder, collections: parseList(s.collections), includeTags: parseList(s.includeTags), excludeTags: parseList(s.excludeTags),
				onlyWithHighlights: s.onlyWithHighlights, includeContent: s.includeContent, updateMode: s.updateMode,
				fileNameTemplate: s.fileNameTemplate, noteTemplate: await this.noteTemplate(), tagPrefix: s.tagPrefix,
			}, s.synced, this.vaultPort(), client, s.serverUrl, htmlToMarkdown,
			(done, total) => notice?.setMessage(`Linkwarden: checking link ${done} of ${total}…`),
			() => this.checkpoint());
			const msg = `Linkwarden: ${r.created} new, ${r.updated} updated, ${r.skipped} unchanged` + (r.errors.length ? `, ${r.errors.length} failed (see console)` : '.');
			r.errors.forEach((e) => console.error('[linkwarden-sync]', e));
			notice?.hide();
			if (!quiet || r.created || r.updated || r.errors.length) new Notice(msg, 8000);
			this.lastQuietError = '';
		} catch (e) {
			notice?.hide();
			const m = e instanceof LinkwardenError ? e.message : 'unexpected error, see console';
			console.error('[linkwarden-sync]', e);
			if (!quiet || m !== this.lastQuietError) new Notice('Linkwarden: ' + m, 10000);
			if (quiet) this.lastQuietError = m;
		} finally {
			await this.saveSettings(); // also after errors: keeps the records of notes already written
			this.running = false;
		}
	}
}
