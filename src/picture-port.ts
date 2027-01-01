// Loads pictures and puts them where Obsidian keeps attachments. The same file is used in all three sync plugins.
import { type App, normalizePath, requestUrl, requireApiVersion } from 'obsidian';
import { pictureCode, type PicturePort } from './core/pictures';

export function picturePort(app: App): PicturePort {
	const { vault, fileManager } = app;
	const index = new Map<string, string>(); // built once per sync
	for (const f of vault.getFiles()) { const c = pictureCode(f.name); if (c) index.set(c, f.name); }
	return {
		find: (code) => index.get(code) ?? null,
		load: async (url) => {
			let timer = 0;
			const timeout = new Promise<never>((_, reject) => { timer = window.setTimeout(() => reject(new Error('no answer')), 15_000); });
			const res = await Promise.race([requestUrl({ url, throw: false }), timeout]).finally(() => window.clearTimeout(timer));
			if (res.status === 429 || res.status >= 500) return 'later';
			return res.status === 200 ? res.arrayBuffer : null;
		},
		save: async (name, data, notePath) => {
			const parent = (p: string) => p.split('/').slice(0, -1).join('/');
			const offered = requireApiVersion('1.5.7') ? await fileManager.getAvailablePathForAttachment(name, notePath) : '';
			// Our own name in that folder, also if another plugin would like a different one: the plugin finds its pictures by name.
			const path = normalizePath(`${parent(offered || notePath)}/${name}`);
			// Is it there by now, for example from another device? Then it is the same picture.
			if (!vault.getFiles().some((f) => f.name === name) && !(await vault.adapter.exists(path))) await vault.createBinary(path, data);
			index.set(pictureCode(name) as string, name);
			return name;
		},
	};
}
