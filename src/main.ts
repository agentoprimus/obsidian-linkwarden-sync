import { htmlToMarkdown, normalizePath, Notice, Plugin, requestUrl, requireApiVersion, TFile, TFolder } from 'obsidian';
import { LinkwardenClient, LinkwardenError } from './core/api';
import { pictureCode, type PicturePort } from './core/pictures';
import { hashText } from './core/text';
import { parseList, syncLinks, type SyncedRecord, type VaultPort } from './core/sync';
import type { HttpFn } from './core/types';
import { DEFAULT_SETTINGS, LinkwardenSettingTab, type PluginSettings } from './settings';

export default class LinkwardenSyncPlugin extends Plugin {
	settings: PluginSettings = { ...DEFAULT_SETTINGS };
	private running = false;
	private unloaded = false;
	private atStart: Record<string, SyncedRecord> = {}; // the records when the running sync started
	private autoSyncTimer: number | null = null;
	private later = 0; // a background sync put off while settings are typed
	private insist = { path: '', at: 0 }; // "Discard my edits" was refused for this note; a second time in a row means the user is sure
	settingsTyped = 0; // when a setting was last changed in the settings tab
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
		this.addCommand({ id: 'discard-edits-current', name: 'Discard my edits and update this note from Linkwarden', checkCallback: (checking) => {
			const id = this.activeLinkId();
			const f = this.app.workspace.getActiveFile();
			if (id === null || !f || !this.settings.serverUrl || this.running) return false;
			if (!checking) void this.sync(false, { id, path: f.path });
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
				if (r.was === oldPath || r.was?.startsWith(oldPath + '/')) { r.was = f.path + r.was.slice(oldPath.length); changed = true; }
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

	onunload() {
		if (this.running) void this.saveSettings(); // the records so far
		window.clearTimeout(this.later);
		this.unloaded = true; // a running sync stops at the next link and no longer saves over newer settings
	}

	/** data.json was changed from outside, usually by a sync tool: take over the settings and records of the other device. */
	async onExternalSettingsChange() {
		const data = (await this.loadData()) as Partial<PluginSettings> | null;
		if (!data) return;
		const { synced, ...rest } = data;
		Object.assign(this.settings, rest);
		const mine = this.settings.synced; // same object on purpose: a running sync and the settings tab hold on to it
		if (!this.running) for (const k of Object.keys(mine)) delete mine[k];
		// During a sync, keep only the records this sync has written itself.
		for (const [k, v] of Object.entries(synced ?? {})) if (!this.running || mine[k] === this.atStart[k]) mine[k] = v;
		this.scheduleAutoSync();
	}

	/** "Check everything again": deleted notes are created again, untouched notes are refreshed, edited ones stay as they are. */
	async startOver() {
		const synced = this.settings.synced;
		for (const [k, r] of Object.entries(synced)) {
			if (!r.path || !(this.app.vault.getAbstractFileByPath(r.path) instanceof TFile)) delete synced[k];
			else synced[k] = { ...r, signature: '', kept: undefined };
		}
		await this.saveSettings();
	}

	/** (Re)start the periodic background sync; 0 minutes = off. */
	scheduleAutoSync() {
		if (this.autoSyncTimer !== null) window.clearInterval(this.autoSyncTimer);
		this.autoSyncTimer = null;
		const min = this.settings.autoSyncMinutes;
		if (!(min > 0)) window.clearTimeout(this.later);
		if (min > 0) {
			this.autoSyncTimer = window.setInterval(() => { if (!this.running) void this.sync(true); }, Math.min(min, 30_000) * 60_000); // longer timers overflow
			this.registerInterval(this.autoSyncTimer);
		}
	}

	async loadSettings() {
		const data = (await this.loadData()) as Partial<PluginSettings> | null;
		this.settings = Object.assign({}, DEFAULT_SETTINGS, data ?? {});
		this.settings.synced ??= {};
		// Early versions did not notice moves, so a later note could get the same path: it belongs to the newest record.
		const last = new Map(Object.entries(this.settings.synced).map(([k, r]) => [r.path, k]));
		for (const [k, r] of Object.entries(this.settings.synced)) if (r.path && last.get(r.path) !== k) r.path = '';
	}

	async saveSettings() {
		await this.saveData(this.settings);
	}

	private http: HttpFn = async (req) => {
		let timer = 0;
		const timeout = new Promise<never>((_, reject) => {
			timer = window.setTimeout(() => reject(new LinkwardenError('The server did not answer within 2 minutes.')), 120_000);
		});
		const res = await Promise.race([
			requestUrl({ url: req.url, method: req.method, headers: req.headers, body: req.body, contentType: req.contentType, throw: false })
				.catch((e: unknown) => { throw new LinkwardenError(`Could not reach the server (${(e as Error).message}).`); }),
			timeout,
		]).finally(() => window.clearTimeout(timer));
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
		let index: Map<number, { path: string; url: unknown }[]> | null = null; // built once per sync
		const file = (p: string) => {
			const f = vault.getAbstractFileByPath(normalizePath(p));
			if (!(f instanceof TFile)) throw new Error(`"${p}" is not a note`);
			return f;
		};
		return {
			ensureFolder: async (p) => {
				const path = normalizePath(p || '/');
				if (path === '/' || vault.getAbstractFileByPath(path)) return path === '/' ? '' : path;
				let cur = '';
				for (const seg of path.split('/')) {
					const next = cur ? `${cur}/${seg}` : seg;
					if (vault.getAbstractFileByPath(next)) { cur = next; continue; }
					// On macOS and Windows "Links" and "links" are the same folder: use the one that is there.
					const parent = cur ? vault.getAbstractFileByPath(cur) : vault.getRoot();
					const twin = parent instanceof TFolder && (await vault.adapter.exists(next))
						? parent.children.find((c) => c instanceof TFolder && c.name.toLowerCase() === seg.toLowerCase()) : undefined;
					if (twin) { cur = twin.path; continue; }
					await vault.createFolder(next);
					cur = next;
				}
				return cur;
			},
			isNote: (p) => vault.getAbstractFileByPath(normalizePath(p)) instanceof TFile,
			// The second check finds names that differ only in case on macOS and Windows.
			exists: async (p) => !!vault.getAbstractFileByPath(normalizePath(p)) || vault.adapter.exists(normalizePath(p)),
			findNote: (id, url, needUrl) => {
				if (!index) {
					index = new Map();
					for (const f of vault.getMarkdownFiles()) {
						const fm = this.app.metadataCache.getFileCache(f)?.frontmatter;
						const v = Number(fm?.linkwarden_id);
						if (!fm || !Number.isInteger(v) || v <= 0) continue;
						index.set(v, [...(index.get(v) ?? []), { path: f.path, url: fm.url }]);
					}
				}
				return index.get(id)?.find((n) => n.url === url || (!needUrl && (n.url === undefined || n.url === null)))?.path ?? null;
			},
			read: async (p) => {
				const f = vault.getAbstractFileByPath(normalizePath(p));
				return f instanceof TFile ? vault.read(f) : '';
			},
			create: async (p, text) => { await vault.create(normalizePath(p), text); },
			replace: async (p, text, expectedHash) => {
				let ok = false;
				await vault.process(file(p), (cur) => { ok = hashText(cur) === expectedHash; return ok ? text : cur; });
				return ok;
			},
		};
	}

	private picturePort(): PicturePort {
		const { vault, fileManager } = this.app;
		const index = new Map<string, string>(); // built once per sync
		for (const f of vault.getFiles()) { const c = pictureCode(f.name); if (c) index.set(c, f.name); }
		return {
			find: (code) => index.get(code) ?? null,
			load: async (url) => {
				let timer = 0;
				const timeout = new Promise<never>((_, reject) => { timer = window.setTimeout(() => reject(new Error('no answer')), 30_000); });
				const res = await Promise.race([requestUrl({ url, throw: false }), timeout]).finally(() => window.clearTimeout(timer));
				return res.status === 200 ? res.arrayBuffer : null;
			},
			save: async (name, data, notePath) => {
				const folder = notePath.split('/').slice(0, -1).join('/');
				const path = requireApiVersion('1.5.7') ? await fileManager.getAvailablePathForAttachment(name, notePath) : normalizePath(`${folder}/${name}`);
				// Another name means: a file with our name came in since the sync started, for example from another device. It is the same picture.
				if (path.split('/').pop() === name && !(await vault.adapter.exists(path))) await vault.createBinary(path, data);
				index.set(pictureCode(name) as string, name);
				return name;
			},
		};
	}

	/** The user's template; '' = built-in. A missing or empty file stops the sync: rewriting every note with another template would be worse. */
	private async noteTemplate(): Promise<string> {
		const p = this.settings.noteTemplateFile;
		if (!p) return '';
		const f = this.app.vault.getAbstractFileByPath(normalizePath(p.endsWith('.md') ? p : p + '.md'));
		const text = f instanceof TFile ? await this.app.vault.read(f) : '';
		if (!text.trim()) throw new LinkwardenError(`template note "${p}" is missing or empty, so nothing was synced. Correct the path in the settings, or clear it to use the built-in template.`);
		return text;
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
		if (this.unloaded || Date.now() - this.lastCheckpoint < 30000) return;
		this.lastCheckpoint = Date.now();
		await this.saveSettings();
	}

	async sync(quiet = false, discard?: { id: number; path: string }) {
		if (this.running) { if (!quiet) new Notice('Linkwarden: a sync is already running.'); return; }
		// Not while settings are being typed: a half-typed address must not get the password, and a half-typed folder no notes.
		if (this.unloaded) return;
		const wait = quiet ? this.settingsTyped + 60_000 - Date.now() : 0;
		if (wait > 0) { window.clearTimeout(this.later); this.later = window.setTimeout(() => { void this.sync(true); }, wait); return; }
		this.running = true;
		this.lastCheckpoint = Date.now();
		this.atStart = { ...this.settings.synced };
		const s = this.settings;
		const notice = quiet ? null : new Notice('Linkwarden: syncing…', 0);
		try {
			const client = this.client();
			const noteTemplate = await this.noteTemplate();
			let links = await client.listLinks({ onPage: (_p, n) => notice?.setMessage(`Linkwarden: fetched ${n} links…`) });
			if (discard) {
				links = links.filter((l) => l.id === discard.id);
				if (!links.length) throw new LinkwardenError('this link no longer exists in Linkwarden, so the note was not changed.');
			}
			const r = await syncLinks(links, {
				folder: s.folder, collections: parseList(s.collections), includeTags: parseList(s.includeTags), excludeTags: parseList(s.excludeTags),
				onlyWithHighlights: s.onlyWithHighlights, includeContent: s.includeContent, updateMode: s.updateMode,
				fileNameTemplate: s.fileNameTemplate, noteTemplate, tagPrefix: s.tagPrefix, savePictures: s.savePictures,
			}, s.synced, this.vaultPort(), client, s.serverUrl, htmlToMarkdown,
			(done, total) => notice?.setMessage(`Linkwarden: checking link ${done} of ${total}…`),
			() => this.checkpoint(),
			() => this.unloaded, discard?.path, !!discard && this.insist.path === discard.path && Date.now() - this.insist.at < 60_000, s.savePictures ? this.picturePort() : undefined);
			if (discard) this.insist = { path: r.errors.some((e) => e.includes('run the command again')) ? discard.path : '', at: Date.now() };
			if (this.unloaded) { notice?.hide(); return; }
			const msg = `Linkwarden: ${r.created} new, ${r.updated} updated, ${r.skipped} unchanged` + (r.kept ? `, ${r.kept} changed in Linkwarden but left alone because the note has (or may have) your edits` : '') + (r.pictures ? `, ${r.pictures} pictures saved` : '') + (r.picturesFailed ? `, ${r.picturesFailed} pictures could not be loaded` : '') + (r.errors.length ? `, ${r.errors.length} failed (see console)` : '.');
			r.errors.forEach((e) => console.error('[linkwarden-sync]', e));
			notice?.hide();
			if (!quiet || r.created || r.updated || r.kept || (r.errors.length && r.errors.join('\n') !== this.lastQuietError)) new Notice(discard && r.errors[0] ? `Linkwarden: ${r.errors[0]}` : msg, 8000);
			this.lastQuietError = r.errors.join('\n');
		} catch (e) {
			notice?.hide();
			const m = e instanceof LinkwardenError ? e.message : 'unexpected error, see console';
			console.error('[linkwarden-sync]', e);
			if (!quiet || m !== this.lastQuietError) new Notice('Linkwarden: ' + m, 10000);
			if (quiet) this.lastQuietError = m;
		} finally {
			if (!this.unloaded) await this.saveSettings(); // also after errors: keeps the records of notes already written
			this.running = false;
		}
	}
}
