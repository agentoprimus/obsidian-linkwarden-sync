// A made-up Linkwarden: just what the plugin asks for.
export interface Article { id: number; n: number; title: string; url: string; html: string; tags: string[]; quotes: [string, string][]; archived: boolean; created: string }
export const entry = (a: Article): any => ({ id: a.id, name: a.title, url: a.url, description: '', type: 'url', collectionId: 1, collection: { id: 1, name: a.archived ? 'archived' : 'unread', parentId: null }, tags: a.tags.map((name, id) => ({ id, name })), createdAt: a.created + '.000Z', updatedAt: 'u' + a.n, readable: a.html ? 'x' : null });
export const api = {
	server: 'https://w', idKey: 'linkwarden_id', key: (id: number) => String(id), fullId: (id: number): any => id, folder: 'W', byStatus: 'W/{{collection}}',
	settings: { serverUrl: 'https://w', token: 't1', folder: 'W', includeContent: true } as Record<string, unknown>,
	token: 't1', per: 50,
	answer(q: any, list: Article[]): any {
		if (q.headers?.Authorization !== 'Bearer ' + api.token) return { status: 401, json: {} };
		const u = new URL(q.url), h = /links\/(\d+)\/highlights/.exec(u.pathname)?.[1], t = /archives\/(\d+)/.exec(u.pathname)?.[1], of = (id?: string) => list.find((x) => x.id === Number(id));
		if (h) return { json: { response: (of(h)?.quotes ?? []).map(([text, comment], i) => ({ id: i + 1, color: 'y', text, comment, startOffset: i, endOffset: i, createdAt: '', updatedAt: text + comment })) } };
		if (t) return of(t)?.html ? { json: { content: of(t)?.html } } : { status: 404, json: {} };
		const from = u.searchParams.get('cursor'), rest = from === null ? list : list.filter((x) => x.id > Number(from)), links = rest.slice(0, api.per);
		return { json: { data: { links: links.map(entry), nextCursor: rest.length > api.per ? (links.at(-1) as Article).id : null } } };
	},
};
