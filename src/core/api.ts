// Linkwarden API client: access-token auth, cursor-paged link listing, per-link highlights, readable archive.
import type { HttpFn, LinkwardenHighlight, LinkwardenLink, SearchPage } from './types';

export class LinkwardenError extends Error {
	constructor(message: string, public status?: number) {
		super(message);
	}
}

export interface ListOptions {
	collectionId?: number;
	onPage?: (page: number, count: number) => void;
}

const notLinkwarden = () => new LinkwardenError('The server answered, but not like Linkwarden does. Check the server URL (a login page, a proxy or maintenance can cause this).', 200);

export class LinkwardenClient {
	constructor(private http: HttpFn, private serverUrl: string, private token: string) {}

	private async call<T>(path: string, method: 'GET' | 'POST' | 'PUT' | 'DELETE' = 'GET', body?: unknown): Promise<T> {
		if (!this.serverUrl || !this.token) {
			throw new LinkwardenError('Fill in the server URL and an access token in the plugin settings.');
		}
		const res = await this.http({
			url: this.serverUrl + path,
			method,
			headers: { Authorization: 'Bearer ' + this.token },
			body: body === undefined ? undefined : JSON.stringify(body),
			contentType: body === undefined ? undefined : 'application/json',
		});
		const msg = (res.json as { response?: unknown } | null)?.response;
		if (res.status === 401) {
			throw new LinkwardenError('Linkwarden rejected the access token' + (typeof msg === 'string' && msg ? ` ("${msg}")` : '') +
				'. If it expired or was revoked, create a new one under Settings > Access Tokens.', 401);
		}
		if (res.status !== 200) {
			throw new LinkwardenError(`Linkwarden returned HTTP ${res.status} for ${path}` + (typeof msg === 'string' ? `: ${msg}` : ''), res.status);
		}
		if (!res.json || typeof res.json !== 'object') {
			throw notLinkwarden();
		}
		return res.json as T;
	}

	/** Checks the server and token; returns the number of links on the first page. */
	async test(): Promise<number> {
		const p = await this.call<SearchPage>('/api/v1/search?sort=0');
		if (!Array.isArray(p.data?.links)) throw notLinkwarden();
		return p.data.links.length;
	}

	/** All links, oldest first, following nextCursor. */
	async listLinks(opts: ListOptions = {}): Promise<LinkwardenLink[]> {
		const out: LinkwardenLink[] = [];
		let cursor: number | null = null;
		for (let page = 1; ; page++) {
			const q = new URLSearchParams({ sort: '1' });
			if (cursor !== null) q.set('cursor', String(cursor));
			if (opts.collectionId) q.set('collectionId', String(opts.collectionId));
			const p = await this.call<SearchPage>('/api/v1/search?' + q.toString());
			const links = p.data?.links;
			if (!Array.isArray(links)) throw notLinkwarden(); // never take an odd answer for "no links"
			out.push(...links);
			opts.onPage?.(page, out.length);
			const next = p.data?.nextCursor ?? null;
			if (next === null || links.length === 0 || (cursor !== null && next <= cursor)) break; // cursor must move forward
			cursor = next;
		}
		return out;
	}

	async highlights(linkId: number): Promise<LinkwardenHighlight[]> {
		const r = await this.call<{ response: LinkwardenHighlight[] }>(`/api/v1/links/${linkId}/highlights`);
		if (!Array.isArray(r.response)) throw notLinkwarden(); // "no highlights" would remove them from the note
		return r.response;
	}

	/** Readable (Readability) archive of a link as HTML, or '' when the server has none. Throws when the request failed. */
	async readableHtml(linkId: number): Promise<string> {
		const res = await this.http({
			url: `${this.serverUrl}/api/v1/archives/${linkId}?format=3`,
			method: 'GET',
			headers: { Authorization: 'Bearer ' + this.token },
		});
		if (res.status === 404 || res.status === 400) return '';
		if (res.status !== 200) throw new LinkwardenError(`Linkwarden returned HTTP ${res.status} for the article text`, res.status);
		const j = res.json as { content?: string } | null;
		return typeof j?.content === 'string' ? j.content : '';
	}
}
