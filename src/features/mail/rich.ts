import type { Address } from './types';

// The composer writes HTML; the quote of a reply starts as plain text; and the
// server wants both. These turn between them, and read a typed recipient line.

const ENTITIES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (char) => ENTITIES[char]);

const LINK = /\bhttps?:\/\/[^\s<>"']+/g;

/** Plain text as simple HTML: paragraphs, links, and "> " lines as a quote. */
export function textToHtml(text: string) {
  const lines = String(text).replace(/\r\n?/g, '\n').split('\n');
  let html = '';
  let depth = 0;
  for (const line of lines) {
    const level = /^(>\s?)+/.exec(line)?.[0].replace(/\s/g, '').length ?? 0;
    while (depth < level) { html += '<blockquote>'; depth += 1; }
    while (depth > level) { html += '</blockquote>'; depth -= 1; }
    const content = line.replace(/^(>\s?)+/, '');
    const safe = escapeHtml(content).replace(LINK, (url) => `<a href="${url}">${url}</a>`);
    html += `${safe || '<br>'}<br>`;
  }
  while (depth > 0) { html += '</blockquote>'; depth -= 1; }
  return html;
}

/** The readable text of an HTML message, as the server will send it. */
export function htmlToText(html: string) {
  return String(html)
    .replace(/<(script|style|head)[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6]|blockquote)>/gi, '\n')
    .replace(/<li[^>]*>/gi, '- ')
    .replace(/<[^>]+>/g, '')
    .replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (entity) => ({ '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&nbsp;': ' ' }[entity] ?? entity))
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export const isBlankHtml = (html: string) => !htmlToText(html).trim();

const EMAIL = /^[^\s@<>()[\]\\,;:"]+@[^\s@<>()[\]\\,;:"]+\.[^\s@<>()[\]\\,;:"]+$/;
export const looksLikeEmail = (value: string) => EMAIL.test(value.trim());

/** "Ana <ana@x.com>, bo@y.com" as checked addresses; photos and commas ignored. */
export function parseAddressList(value: string): Address[] {
  return String(value)
    .split(/[,;]/)
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const angled = /^(.*)<([^<>]+)>\s*$/.exec(part);
      if (angled) return { name: angled[1].trim().replace(/^"|"$/g, ''), address: angled[2].trim() };
      return looksLikeEmail(part) ? { name: '', address: part } : { name: part, address: '' };
    })
    .filter((entry) => entry.address || entry.name);
}

/** Matches a typed name to a contact, so "Ana" becomes "Ana <ana@x.com>". */
export function resolveNames(value: string, contacts: { name: string; email: string }[]) {
  const byName = new Map(contacts.filter((c) => c.name).map((c) => [c.name.toLowerCase(), c]));
  return String(value)
    .split(/[,;]/)
    .map((part) => {
      const clean = part.trim();
      if (!clean) return '';
      if (clean.includes('<') || looksLikeEmail(clean)) return clean;
      const contact = byName.get(clean.toLowerCase());
      return contact ? (contact.name ? `${contact.name} <${contact.email}>` : contact.email) : clean;
    })
    .filter(Boolean)
    .join(', ');
}
