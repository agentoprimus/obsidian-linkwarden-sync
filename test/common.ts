import assert from 'node:assert/strict';
import { pictureCode } from '../src/core/pictures';
import { hashText } from '../src/core/text';
export const md = (h: string) => h.replace(/<br>/g, '\n\n').replace(/<img src="([^"]*)">/g, '![p]($1)').replace(/<[^>]+>/g, '').trim();
export const count = (s: string, x: string) => s.split(x).length - 1;
export const vault = (own?: any) => { const files = new Map<string, string>(), bins = new Map<string, any>(); return { files, bins, before: null as any, ensureFolder: async (p: string) => p, exists: async (p: string) => files.has(p) || bins.has(p), isNote: (p: string) => files.has(p), read: async (p: string) => files.get(p) ?? '', create: async (p: string, t: string) => { files.set(p, t); },
	async replace(p: string, t: string, h: string) { if (this.before) { const f = this.before; this.before = null; f(); } if (hashText(files.get(p)!) !== h) return false; files.set(p, t); return true; },
	findNote: (id: any, u: any, n: any) => [...files].find(([, t]) => own(t, id, Array.isArray(u) ? u : u, n))?.[0] ?? null,
	rename: async (a: string, b: string) => { files.set(b, files.get(a)!); files.delete(a); }, createBinary: async (p: string, d: any) => { bins.set(p, d); } } as any; };
export const pics = () => { const f = new Map<string, string>(); return { down: false, onLoad: null as any, loads: 0, find: (c: string) => f.get(c) ?? null,
	async load() { this.loads++; if (this.onLoad) { const g = this.onLoad; this.onLoad = null; g(); } if (this.down) throw new Error('down'); const b = new Uint8Array(200); b.set([0x89, 80, 78, 71, 13, 10, 26, 10]); return b.buffer; }, save: async (n: string) => { f.set(pictureCode(n)!, n); return n; } } as any; };
/** state: { n, paras: string[], hs: [id, quote, comment][], title, flag } */
export const fresh = (): any => ({ n: 1, paras: ['P1 alpha beta gamma delta epsilon zeta eta'], hs: [], title: 'one', flag: 0 });
export async function fuzz(mk: () => any, go: (v: any, rec: any, s: any, set: any, p: any) => Promise<any>, path: string, templates: string[], rounds: number, modes = ['update']) {
	let seed = 5; const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n; const bad = new Map<string, [number, string]>(); let upd = 0, kept = 0;
	const words = 'lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod tempor'.split(' '); const sent = (k: number) => Array.from({ length: k }, () => words[rnd(words.length)]).join(' ');
	for (let round = 0; round < rounds; round++) {
		const v = mk(), p = pics(), recs: any[] = [{}, {}], s = fresh(), tokens: string[] = [], log: string[] = [], set = { noteTemplate: templates[rnd(templates.length)], savePictures: !rnd(2), updateMode: modes[rnd(modes.length)] }; let uid = 0, pid = 1, disk: any = null, undo = '';
		if (!rnd(2)) s.paras = [];
		for (let step = 0; step < 14; step++) {
			const t = v.files.get(path), k = rnd(13);
			if (k < 2) { s.n++; s.paras.push(`P${++pid}x ` + sent(7 + rnd(20)) + (rnd(4) ? '' : ` <img src="https://x.org/${pid}.png">`)); log.push('server+para'); }
			else if (k === 2 && s.paras.length) { s.n++; const i = rnd(s.paras.length); s.paras[i] += ' fixed' + s.n; log.push('server fix ' + i); }
			else if (k === 3) { s.n++; s.hs.push([++pid, `H${pid}x ` + sent(3 + rnd(12)), rnd(2) ? '' : `C${pid}x ` + sent(4)]); log.push('server+hl'); }
			else if (k === 4) { s.n++; s.title = 'title' + s.n; log.push('server title'); }
			else if (k === 5 && t) { const u = `U${++uid}x`; tokens.push(u); v.files.set(path, t + (/\n$/.test(t) ? '' : '\n') + (rnd(2) ? '\n' : '') + u + ' ' + sent(1 + rnd(9)) + (rnd(2) ? '\n' : '')); log.push('own ' + u); }
			else if (k === 6 && t && /P\d+x \w+ /.test(t)) { const u = `E${++uid}x`; tokens.push(u); v.files.set(path, t.replace(/(P\d+x \w+ )/, `$1${u} `)); log.push('inside ' + u); }
			else if (k === 7) { const d = rnd(2); if (disk) { recs[d] = structuredClone(disk); log.push('crash dev' + d); } }
			else if (k === 8) { disk = structuredClone(recs[rnd(2)]); }
			else if (k === 9) p.down = !p.down;
			else if (k === 10 && !rnd(3)) { recs[rnd(2)] = {}; log.push('forget'); }
			else { const d = rnd(2); for (const r of Object.values(recs[d]) as any[]) if (r.pics) r.pics = [0, 0]; if (t && !rnd(6)) { const u = `R${++uid}x`; tokens.push(u); v.before = () => v.files.set(path, v.files.get(path)! + `\n${u} race\n`); }
				const armed = !!v.before; const r = await go(v, recs[d], s, set, p); if (armed && v.before) { v.before = null; tokens.pop(); } log.push(`sync dev${d} ${JSON.stringify([r.created, r.updated, r.kept, r.errors])}`); upd += r.updated; kept += r.kept; }
			const now = v.files.get(path) ?? ''; let why = '';
			for (const u of tokens) { const c = count(now, u + ' '); if (c !== 1) why = `own text ${c === 0 ? 'LOST' : 'doubled'}`; }
			for (let i = 1; i <= pid; i++) for (const x of ['P', 'H', 'C']) if (count(now, x + i + 'x ') > 1) why ||= `server text ${x} doubled`;
			if (v.files.size > 1) why ||= 'second note';
			if (why) { const b = bad.get(why); if (!b || log.length < b[0]) bad.set(why, [log.length, JSON.stringify(set) + '\n' + log.join('\n') + '\n' + now]); break; }
		}
	}
	console.log('updated', upd, 'kept', kept, 'problems', bad.size); for (const [w, [, l]] of bad) console.log('FUZZ!! ' + w + '\n' + l + '\n-----');
	return bad.size;
}
