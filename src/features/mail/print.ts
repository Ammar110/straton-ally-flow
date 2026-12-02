import { cleanMailHtml } from './sanitize';
import { escapeHtml, htmlToText } from './rich';
import type { Address } from './types';

// Print (and so Save as PDF, which is a print target) and Read aloud. Both use
// only what the browser has: a print window and the speech synthesiser.

const label = (address: Address | null) => (address ? (address.name ? `${address.name} <${address.address}>` : address.address) : '');

export function printMessage({ subject, from, to, date, html, text }: {
  subject: string;
  from: Address | null;
  to: Address[];
  date: string | null;
  html: string | null;
  text: string | null;
}) {
  let body: string;
  if (html) {
    const clean = cleanMailHtml(html, { allowRemote: true }).document;
    body = clean.replace(/^<!doctype html>[\s\S]*?<body>/i, '').replace(/<\/body>[\s\S]*$/i, '');
  } else {
    body = `<pre style="white-space:pre-wrap;font:14px/1.55 Inter,system-ui,sans-serif">${escapeHtml(text ?? '')}</pre>`;
  }
  const header = `<div style="border-bottom:1px solid #e4e4e7;padding-bottom:10px;margin-bottom:16px">
    <h1 style="font-size:18px;margin:0 0 6px">${escapeHtml(subject || '(no subject)')}</h1>
    <p style="margin:0;color:#52525b">From ${escapeHtml(label(from))}</p>
    <p style="margin:0;color:#52525b">To ${escapeHtml(to.map(label).join(', ') || 'undisclosed recipients')}</p>
    <p style="margin:0;color:#52525b">${escapeHtml(date ? new Date(date).toLocaleString() : '')}</p>
  </div>`;
  const document = `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(subject || 'Message')}</title>
    <style>@page{margin:18mm}body{margin:0;font:14px/1.55 Inter,system-ui,-apple-system,'Segoe UI',sans-serif;color:#18181b}img{max-width:100%;height:auto}table{max-width:100%}a{color:#4f46e5}blockquote{margin:0 0 0 8px;padding-left:12px;border-left:2px solid #e4e4e7;color:#52525b}</style>
    </head><body>${header}${body}</body></html>`;
  const sheet = window.open('', '_blank', 'width=880,height=720');
  if (!sheet) return false;
  sheet.document.write(document);
  sheet.document.close();
  sheet.focus();
  sheet.setTimeout(() => sheet.print(), 250);
  return true;
}

/** Reads a message aloud: subject, sender, then the text. */
export function readAloud(text: string) {
  if (!('speechSynthesis' in window) || typeof SpeechSynthesisUtterance === 'undefined') return false;
  window.speechSynthesis.cancel();
  const speech = new SpeechSynthesisUtterance(text.slice(0, 20000));
  speech.rate = 1;
  window.speechSynthesis.speak(speech);
  return true;
}

export function stopReading() {
  if ('speechSynthesis' in window) window.speechSynthesis.cancel();
}

/** The words to read out, from the text of a message. */
export const readingText = (subject: string, from: string, body: string | null) =>
  `${subject}. From ${from}. ${htmlToText(body ?? '') || 'This message has no text.'}`;
