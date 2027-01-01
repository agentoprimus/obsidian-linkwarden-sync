import { App, PluginSettingTab, Setting, SettingDefinitionItem, requireApiVersion } from 'obsidian';
import type LinkwardenSyncPlugin from './main';
import type { SyncedRecord, UpdateMode } from './core/sync';
import { DEFAULT_FILENAME_TEMPLATE, DEFAULT_NOTE_TEMPLATE } from './core/note';
import { normalizeServerUrl } from './core/text';

export interface PluginSettings {
	serverUrl: string;
	token: string;
	folder: string;
	collections: string; // comma-separated collection names
	includeTags: string;
	excludeTags: string;
	onlyWithHighlights: boolean;
	includeContent: boolean;
	savePictures: boolean;
	updateMode: UpdateMode;
	fileNameTemplate: string;
	noteTemplateFile: string;
	tagPrefix: string;
	syncOnStartup: boolean;
	autoSyncMinutes: number; // 0 = off
	synced: Record<string, SyncedRecord>;
}

export const DEFAULT_SETTINGS: PluginSettings = {
	serverUrl: '',
	token: '',
	folder: 'Linkwarden',
	collections: '',
	includeTags: '',
	excludeTags: '',
	onlyWithHighlights: false,
	includeContent: false,
	savePictures: false,
	updateMode: 'update',
	fileNameTemplate: DEFAULT_FILENAME_TEMPLATE,
	noteTemplateFile: '',
	tagPrefix: '',
	syncOnStartup: false,
	autoSyncMinutes: 0,
	synced: {},
};

type Row = { name: string; desc?: string; render: (setting: Setting) => unknown };
type Section = { heading: string; rows: Row[] };

export class LinkwardenSettingTab extends PluginSettingTab {
	constructor(app: App, private plugin: LinkwardenSyncPlugin) {
		super(app, plugin);
	}

	private sections(): Section[] {
		const s = this.plugin.settings;
		const save = async () => { this.plugin.settingsTyped = Date.now(); await this.plugin.saveSettings(); };
		const forgetDesc = () => `The plugin remembers ${Object.keys(s.synced).length} synced links. The next sync then checks every link again: notes you deleted are created again, notes you did not touch are refreshed, and notes you edited stay as they are.`;
		return [
			{ heading: 'Connection', rows: [
				{ name: 'Access token', desc: 'Create one in Linkwarden under Settings > Access Tokens and choose "Never" as expiry (tokens otherwise expire after a week). ' +
					'The token is stored in this plugin\'s data file in your vault. The plugin only talks to the server you enter, and only reads (with "Save pictures in the vault", also to the websites the pictures are on).', render: () => {} },
				{ name: 'Server URL', desc: 'For example https://cloud.linkwarden.app or your own server.', render: (st) => st
					.addText((t) => t.setPlaceholder('https://links.example.com').setValue(s.serverUrl).onChange(async (v) => {
						s.serverUrl = normalizeServerUrl(v); await save();
					})) },
				{ name: 'Token', render: (st) => st.addText((t) => { t.inputEl.type = 'password'; t.setValue(s.token).onChange(async (v) => { s.token = v.trim(); await save(); }); }) },
				{ name: 'Test connection', render: (st) => st.addButton((b) => b.setButtonText('Test').onClick(() => this.plugin.testConnection())) },
			] },
			{ heading: 'What to sync', rows: [
				{ name: 'Folder', desc: 'Created if it does not exist. Can use variables, e.g. Linkwarden/{{collection}} or Linkwarden/{{created_year}}.', render: (st) => st
					.addText((t) => t.setValue(s.folder).onChange(async (v) => { s.folder = v.trim(); await save(); })) },
				{ name: 'Only these collections', desc: 'Comma-separated collection names. Empty = all collections.', render: (st) => st
					.addText((t) => t.setPlaceholder('Reading, Research').setValue(s.collections).onChange(async (v) => { s.collections = v; await save(); })) },
				{ name: 'Only links with these tags', desc: 'Comma-separated. Empty = no tag restriction.', render: (st) => st
					.addText((t) => t.setPlaceholder('obsidian, read').setValue(s.includeTags).onChange(async (v) => { s.includeTags = v; await save(); })) },
				{ name: 'Skip links with these tags', desc: 'Comma-separated. Wins over the setting above.', render: (st) => st
					.addText((t) => t.setPlaceholder('later').setValue(s.excludeTags).onChange(async (v) => { s.excludeTags = v; await save(); })) },
				{ name: 'Only links with highlights', render: (st) => st.addToggle((t) => t.setValue(s.onlyWithHighlights).onChange(async (v) => { s.onlyWithHighlights = v; await save(); })) },
				{ name: 'Include the article text', desc: 'Adds the readable version Linkwarden preserved ({{content}}). Links without a readable archive get an empty {{content}}.', render: (st) => st
					.addToggle((t) => t.setValue(s.includeContent).onChange(async (v) => { s.includeContent = v; await save(); })) },
				{ name: 'Save pictures in the vault', desc: 'Saves the pictures in new and updated notes as files, so they are there offline and after the website is gone. They go where Obsidian puts your attachments. The plugin loads them from the websites they are on. What cannot be loaded keeps its web address; if a site does not answer, the plugin tries again later. Most pictures are in the article text, see above.', render: (st) => st
					.addToggle((t) => t.setValue(s.savePictures).onChange(async (v) => { s.savePictures = v; await save(); })) },
				{ name: 'When a link changes in Linkwarden', desc: '"Update the note" rewrites it from the template when the link, its highlights or your template change, and keeps what you wrote below it. If you edited anything else in the note, it is left alone. "Keep my note" does not change a note after it is created. Notes you delete are not created again.', render: (st) => st
					.addDropdown((d) => d.addOptions({ update: 'Update the note', 'create-once': 'Keep my note' })
						.setValue(s.updateMode).onChange(async (v) => { s.updateMode = v as UpdateMode; await save(); })) },
				{ name: 'Sync when Obsidian starts', render: (st) => st.addToggle((t) => t.setValue(s.syncOnStartup).onChange(async (v) => { s.syncOnStartup = v; await save(); })) },
				{ name: 'Sync every N minutes', desc: 'Syncs in the background while Obsidian is open. 0 = off, minimum 5. A notice appears only when notes were added or changed.', render: (st) => st
					.addText((t) => t.setPlaceholder('0').setValue(String(s.autoSyncMinutes)).onChange(async (v) => {
						const n = Math.max(0, parseInt(v) || 0);
						s.autoSyncMinutes = n > 0 && n < 5 ? 5 : n;
						await save();
						this.plugin.scheduleAutoSync();
					})) },
			] },
			{ heading: 'Notes', rows: [
				{ name: 'File name template', desc: 'Variables like {{title}}, {{created_date}}, {{domain}}, {{id}}. Unsafe characters are removed.', render: (st) => st
					.addText((t) => t.setValue(s.fileNameTemplate).onChange(async (v) => { s.fileNameTemplate = v || DEFAULT_FILENAME_TEMPLATE; await save(); })) },
				{ name: 'Note template file', desc: 'Optional: path to a note in your vault used as the template. Leave empty for the built-in template. Keep "linkwarden_id: {{id}}" in its front matter, so the plugin can find notes you move.', render: (st) => st
					.addText((t) => t.setPlaceholder('Templates/Linkwarden.md').setValue(s.noteTemplateFile).onChange(async (v) => { s.noteTemplateFile = v.trim(); await save(); })) },
				{ name: 'Tag prefix', desc: 'Optional, e.g. "lw/" turns tag "news" into #lw/news.', render: (st) => st
					.addText((t) => t.setValue(s.tagPrefix).onChange(async (v) => { s.tagPrefix = v.trim(); await save(); })) },
				{ name: 'Template variables', desc: 'Variables you can use in the note template, and the built-in template.', render: (st) => {
					const details = st.descEl.createEl('details');
					details.createEl('summary', { text: 'Show' });
					details.createEl('p', { text: 'Variables: title, title_yaml, url, url_yaml, domain, linkwarden_link, linkwarden_link_yaml, description, collection, collection_yaml, tags, tags_yaml, tag_names, first_tag, type, created_date, created_year, created_month, updated_at, highlights, highlight_count, content, id, synced_date. Use the *_yaml variants inside front matter.' });
					details.createEl('pre', { text: DEFAULT_NOTE_TEMPLATE });
				} },
			] },
			{ heading: 'Maintenance', rows: [
				{ name: 'Check everything again', desc: forgetDesc(), render: (st) => st
					.addButton((b) => {
						b.setButtonText('Start over');
						if (requireApiVersion('1.13.0')) b.setDestructive(); else b.setWarning();
						b.onClick(async () => { await this.plugin.startOver(); st.setDesc(forgetDesc()); });
					}) },
			] },
		];
	}

	getSettingDefinitions(): SettingDefinitionItem[] {
		return this.sections().map((sec) => ({
			type: 'group' as const,
			heading: sec.heading,
			items: sec.rows.map((r) => ({ name: r.name, desc: r.desc, render: (st: Setting) => { r.render(st); } })),
		}));
	}

	display(): void {
		const { containerEl } = this;
		containerEl.empty();
		for (const sec of this.sections()) {
			new Setting(containerEl).setName(sec.heading).setHeading();
			for (const r of sec.rows) {
				const st = new Setting(containerEl).setName(r.name);
				if (r.desc) st.setDesc(r.desc);
				r.render(st);
			}
		}
	}
}
