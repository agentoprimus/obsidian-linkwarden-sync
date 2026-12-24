// Shapes of the Linkwarden API objects we use (checked against Linkwarden 2.17 and 2.18, /api/v1/search and /api/v1/links/{id}/highlights).
export interface LinkwardenTag {
	id: number;
	name: string;
}

export interface LinkwardenCollection {
	id: number;
	name: string;
	parentId: number | null;
}

export interface LinkwardenHighlight {
	id: number;
	color: string;
	text: string;
	comment: string | null;
	startOffset: number;
	endOffset: number;
	createdAt: string;
	updatedAt: string;
}

export interface LinkwardenLink {
	id: number;
	name: string;
	url: string | null;
	description: string;
	type: string; // url | pdf | image
	collectionId: number;
	collection?: LinkwardenCollection;
	tags: LinkwardenTag[];
	createdAt: string;
	updatedAt: string;
	importDate?: string | null;
	readable?: string | null; // path of the readable archive, or null / "unavailable"
	pinnedBy?: unknown[];
	textContent?: string | null;
}

export interface SearchPage {
	data: { links: LinkwardenLink[]; nextCursor: number | null };
	success?: boolean;
	message?: string;
}

/** Minimal HTTP abstraction so the core can be tested without Obsidian (plugin passes requestUrl). */
export interface HttpRequest {
	url: string;
	method: 'GET' | 'POST' | 'PUT' | 'DELETE';
	headers?: Record<string, string>;
	body?: string;
	contentType?: string;
}
export interface HttpResponse {
	status: number;
	json: unknown;
	text?: string;
}
export type HttpFn = (req: HttpRequest) => Promise<HttpResponse>;
