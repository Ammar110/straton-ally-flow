import { randomUUID } from 'node:crypto';
import addressparser from 'nodemailer/lib/addressparser';
import MailComposer from 'nodemailer/lib/mail-composer';
import { MailError } from './errors.js';
import { htmlToText } from './html.js';

export const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;
const MAX_RECIPIENTS = 100;
const MAX_BODY_CHARS = 1_000_000;
const MAX_HTML_CHARS = 500_000;
const IMPORTANCE = ['high', 'normal', 'low'];
const SENSITIVITY = ['normal', 'personal', 'private', 'confidential'];
const IMPORTANCE_HEADERS = {
  high: { 'X-Priority': '1 (Highest)', Importance: 'High' },
  low: { 'X-Priority': '5 (Lowest)', Importance: 'Low' },
};
const SENSITIVITY_HEADERS = { personal: 'Personal', private: 'Private', confidential: 'Confidential' };
const EMAIL = /^[^\s@<>()[\]\\,;:"]+@[^\s@<>()[\]\\,;:"]+\.[^\s@<>()[\]\\,;:"]+$/;

/** "Ana <ana@x.com>, bo@y.com" or a list of either, as checked { name, address } pairs. */
export function parseRecipients(value, label) {
  const raw = Array.isArray(value) ? value.join(',') : String(value ?? '');
  const parsed = addressparser(raw, { flatten: true });
  const list = [];
  for (const entry of parsed) {
    const address = String(entry.address ?? '').trim();
    if (!address) {
      const typed = String(entry.name ?? '').trim();
      if (typed) throw new MailError(400, 'bad_address', `${label}: "${typed.slice(0, 80)}" is not an email address.`);
      continue;
    }
    if (!EMAIL.test(address) || address.length > 254) throw new MailError(400, 'bad_address', `${label}: "${address}" is not an email address.`);
    list.push({ name: String(entry.name ?? '').replace(/[\r\n]+/g, ' ').slice(0, 120), address });
  }
  return list;
}

const escapeHtml = (text) => text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const linkify = (html) => html.replace(/\bhttps?:\/\/[^\s<>"']+/g, (url) => `<a href="${url}">${url}</a>`);

/** Plain text as simple HTML: paragraphs, links, and "> " lines as a quote. */
export function textToHtml(text) {
  const lines = String(text).replace(/\r\n?/g, '\n').split('\n');
  let html = '';
  let quoteDepth = 0;
  for (const line of lines) {
    const depth = /^(>\s?)+/.exec(line)?.[0].replace(/\s/g, '').length ?? 0;
    while (quoteDepth < depth) { html += '<blockquote style="margin:0 0 0 .8ex;border-left:2px solid #ccc;padding-left:1ex">'; quoteDepth += 1; }
    while (quoteDepth > depth) { html += '</blockquote>'; quoteDepth -= 1; }
    const content = line.replace(/^(>\s?)+/, '');
    html += `${linkify(escapeHtml(content)) || '<br>'}${content ? '<br>' : ''}`;
  }
  while (quoteDepth > 0) { html += '</blockquote>'; quoteDepth -= 1; }
  return `<div style="font-family:sans-serif;font-size:14px;line-height:1.5">${html}</div>`;
}

function cleanFilename(name) {
  const base = String(name ?? '').split(/[\\/]/).pop().replace(/[\0-\x1f\x7f]/g, '').trim();
  return base.slice(0, 200) || 'attachment';
}

const ID_LIST = /^(<[^<>\s]{1,250}>\s*){0,30}$/;

/**
 * Checks what the browser sent and returns nodemailer's message fields.
 * Attachments given by reference ({ ref }) are left for the caller to fetch.
 */
export function readDraft(input, { requireRecipients = true } = {}) {
  const to = parseRecipients(input?.to, 'To');
  const cc = parseRecipients(input?.cc, 'Cc');
  const bcc = parseRecipients(input?.bcc, 'Bcc');
  if (requireRecipients && to.length + cc.length + bcc.length === 0) throw new MailError(400, 'no_recipients', 'Add at least one recipient.');
  if (to.length + cc.length + bcc.length > MAX_RECIPIENTS) throw new MailError(400, 'too_many_recipients', `You can send to at most ${MAX_RECIPIENTS} people at once.`);
  const subject = String(input?.subject ?? '').replace(/[\r\n]+/g, ' ').slice(0, 900);
  const text = String(input?.text ?? '');
  if (text.length > MAX_BODY_CHARS) throw new MailError(413, 'too_large', 'The message text is too long.');
  const html = String(input?.html ?? '');
  if (html.length > MAX_HTML_CHARS) throw new MailError(413, 'too_large', 'The message is too long.');
  const importance = IMPORTANCE.includes(input?.importance) ? input.importance : 'normal';
  const sensitivity = SENSITIVITY.includes(input?.sensitivity) ? input.sensitivity : 'normal';
  const readReceipt = input?.readReceipt === true;
  const deliveryReceipt = input?.deliveryReceipt === true;
  const inReplyTo = typeof input?.inReplyTo === 'string' && ID_LIST.test(input.inReplyTo) ? input.inReplyTo.trim() : undefined;
  const references = Array.isArray(input?.references) ? input.references.filter((id) => typeof id === 'string' && ID_LIST.test(id)).slice(-30) : [];

  let total = 0;
  const uploads = [];
  const refs = [];
  for (const item of Array.isArray(input?.attachments) ? input.attachments.slice(0, 50) : []) {
    if (item?.ref) {
      const uid = Number(item.ref.uid);
      if (item.ref.raw === true) {
        if (typeof item.ref.folder !== 'string' || !Number.isInteger(uid) || uid < 1) {
          throw new MailError(400, 'bad_attachment', 'One of the attachments is not valid.');
        }
        refs.push({ folder: item.ref.folder, uid, raw: true, filename: String(item.ref.filename ?? '').slice(0, 200) });
        continue;
      }
      if (typeof item.ref.folder !== 'string' || !Number.isInteger(uid) || uid < 1 || typeof item.ref.part !== 'string' || !/^[\d.]{1,40}$/.test(item.ref.part)) {
        throw new MailError(400, 'bad_attachment', 'One of the attachments is not valid.');
      }
      refs.push({ folder: item.ref.folder, uid, part: item.ref.part });
      continue;
    }
    if (typeof item?.data !== 'string') throw new MailError(400, 'bad_attachment', 'One of the attachments is not valid.');
    const content = Buffer.from(item.data, 'base64');
    total += content.length;
    if (total > MAX_ATTACHMENT_BYTES) throw new MailError(413, 'too_large', 'The attachments are too large to send. The limit is 25 MB.');
    const contentType = typeof item.type === 'string' && /^[\w.+-]+\/[\w.+-]+$/.test(item.type) ? item.type : 'application/octet-stream';
    uploads.push({ filename: cleanFilename(item.name), content, contentType });
  }

  return {
    to, cc, bcc, subject, text, html, importance, sensitivity, readReceipt, deliveryReceipt,
    inReplyTo, references, uploads, refs, uploadBytes: total,
  };
}

/**
 * Builds the message. Returns the bytes to send (no Bcc header) and the bytes
 * to keep in Sent or Drafts (with Bcc), sharing one Message-ID.
 */
export async function buildMessage(account, draft, attachments = []) {
  const domain = String(account.email).split('@')[1] || 'flow.local';
  const headers = { 'X-Mailer': 'Flow' };
  if (IMPORTANCE_HEADERS[draft.importance]) Object.assign(headers, IMPORTANCE_HEADERS[draft.importance]);
  if (SENSITIVITY_HEADERS[draft.sensitivity]) headers.Sensitivity = SENSITIVITY_HEADERS[draft.sensitivity];
  if (draft.readReceipt) headers['Disposition-Notification-To'] = account.email;
  if (draft.deliveryReceipt) headers['Return-Receipt-To'] = account.email;
  const mail = {
    from: { name: account.display_name || '', address: account.email },
    to: draft.to,
    cc: draft.cc,
    bcc: draft.bcc,
    subject: draft.subject,
    text: draft.text || htmlToText(draft.html),
    html: draft.html.trim() ? draft.html : textToHtml(draft.text),
    inReplyTo: draft.inReplyTo,
    references: draft.references.length ? draft.references.join(' ') : undefined,
    attachments,
    messageId: `<${randomUUID()}@${domain}>`,
    date: new Date(),
    headers,
  };
  const sendable = await new MailComposer(mail).compile().build();
  const kept = new MailComposer(mail).compile();
  kept.keepBcc = true;
  const copy = await kept.build();
  const envelope = {
    from: account.email,
    to: [...draft.to, ...draft.cc, ...draft.bcc].map((r) => r.address),
  };
  return { raw: sendable, copy, envelope, messageId: mail.messageId };
}
