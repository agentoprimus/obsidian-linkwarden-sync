// Turn a Linkwarden link (+ its highlights) into template variables, a file name and the note text.
import type { LinkwardenHighlight, LinkwardenLink } from './types';
import { isoDate, renderTemplate, sanitizeFileName, yamlList, yamlString } from './text';

export type HtmlToMarkdown = (html: string) => string;

export const DEFAULT_NOTE_TEMPLATE = `---
title: {{title_yaml}}
url: {{url_yaml}}
linkwarden_url: {{linkwarden_link_yaml}}
collection: {{collection_yaml}}
tags: {{tags_yaml}}
saved: {{created_date}}
linkwarden_id: {{id}}
---
# {{title}}

[Original]({{url}}) · [Linkwarden]({{linkwarden_link}})

{{description}}

{{highlights}}

{{content}}
`;

export const DEFAULT_FILENAME_TEMPLATE = '{{title}}';

export function highlightsMarkdown(hs: LinkwardenHighlight[]): string {
	return [...hs]
		.sort((a, b) => a.startOffset - b.startOffset)
		.map((h) => {
			const quote = (h.text || '').trim().split('\n').map((l) => '> ' + l).join('\n');
			const c = (h.comment || '').trim();
			return c ? `${quote}\n\n${c}` : quote;
		})
		.join('\n\n');
}

export function linkVariables(
	l: LinkwardenLink,
	highlights: LinkwardenHighlight[],
	serverUrl: string,
	htmlToMd: HtmlToMarkdown,
	tagPrefix = '',
	contentHtml = ''
): Record<string, string> {
	const tags = (l.tags ?? []).map((t) => tagPrefix + t.name.trim().replace(/\s+/g, '-'));
	const title = (l.name || '').trim() || l.url || 'Untitled';
	const url = l.url ?? '';
	const lwLink = `${serverUrl}/links/${l.id}`;
	const collection = l.collection?.name ?? '';
	let domain = '';
	try { domain = url ? new URL(url).hostname.replace(/^www\./, '') : ''; } catch { /* not a URL */ }
	return {
		id: String(l.id),
		title,
		title_yaml: yamlString(title),
		url,
		url_yaml: yamlString(url),
		domain,
		linkwarden_link: lwLink,
		linkwarden_link_yaml: yamlString(lwLink),
		description: (l.description ?? '').trim(),
		collection,
		collection_yaml: yamlString(collection),
		tags: tags.map((t) => '#' + t).join(' '),
		tags_yaml: yamlList(tags),
		tag_names: (l.tags ?? []).map((t) => t.name).join(', '),
		first_tag: (l.tags ?? [])[0]?.name ?? '',
		type: l.type ?? '',
		created_at: l.createdAt ?? '',
		created_date: isoDate(l.createdAt),
		created_year: isoDate(l.createdAt).slice(0, 4),
		created_month: isoDate(l.createdAt).slice(0, 7),
		updated_at: l.updatedAt ?? '',
		highlights: highlightsMarkdown(highlights),
		highlight_count: String(highlights.length),
		content: contentHtml ? htmlToMd(contentHtml).trim() : '',
		synced_date: new Date().toISOString().slice(0, 10),
	};
}

export function noteFileName(vars: Record<string, string>, template: string): string {
	return sanitizeFileName(renderTemplate(template || DEFAULT_FILENAME_TEMPLATE, vars)) + '.md';
}

export function noteText(vars: Record<string, string>, template: string): string {
	// Collapse the gaps empty variables leave behind, but not blank lines inside code blocks.
	return renderTemplate(template || DEFAULT_NOTE_TEMPLATE, vars)
		.split(/(^(?:```|~~~)[^\n]*\n[\s\S]*?^(?:```|~~~)[ \t]*$)/m)
		.map((part, i) => (i % 2 ? part : part.replace(/\n{3,}/g, '\n\n')))
		.join('');
}
