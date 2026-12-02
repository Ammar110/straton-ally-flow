import { format, isThisYear, isToday, isYesterday } from 'date-fns';
import {
  Archive, File, FileText, Folder, Inbox, Send, ShieldAlert, Trash2, type LucideIcon,
} from 'lucide-react';
import type { Address, FolderRole, FullMessage, MailAccount } from './types';

export const FOLDER_ICONS: Record<Exclude<FolderRole, null>, LucideIcon> = {
  inbox: Inbox,
  drafts: FileText,
  sent: Send,
  archive: Archive,
  spam: ShieldAlert,
  trash: Trash2,
};

export const folderIcon = (role: FolderRole): LucideIcon => (role ? FOLDER_ICONS[role] : Folder);

/** The colour dot a category keeps in the list, the message and its settings. */
const CATEGORY_TINTS: Record<string, string> = {
  slate: 'bg-slate-500', red: 'bg-red-500', amber: 'bg-amber-500', green: 'bg-emerald-500', blue: 'bg-sky-500',
  indigo: 'bg-indigo-500', violet: 'bg-violet-500', rose: 'bg-rose-500', teal: 'bg-teal-500',
};
export const categoryDot = (color: string) => CATEGORY_TINTS[color] ?? CATEGORY_TINTS.slate;
export const fileIcon = File;

/** Short date for a list row: time today, "Yesterday", day and month, or a full date. */
export function listDate(iso: string | null) {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  if (isToday(date)) return format(date, 'HH:mm');
  if (isYesterday(date)) return 'Yesterday';
  if (isThisYear(date)) return format(date, 'd MMM');
  return format(date, 'd MMM yyyy');
}

export function fullDate(iso: string | null) {
  if (!iso) return '';
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? '' : format(date, 'EEE d MMM yyyy, HH:mm');
}

export const displayName = (a: Address | null | undefined) => (a ? a.name || a.address : 'Unknown sender');
export const formatAddress = (a: Address) => (a.name ? `${a.name.replace(/[",<>]/g, '')} <${a.address}>` : a.address);
export const formatAddresses = (list: Address[]) => list.map(formatAddress).join(', ');

export function fileSize(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function initials(text: string) {
  const parts = text.replace(/@.*/, '').split(/[\s._-]+/).filter(Boolean);
  return ((parts[0]?.[0] ?? '') + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase() || '?';
}

/** The muted tints chat uses for people, so a sender or a mailbox keeps one colour everywhere. */
const TINTS = [
  'bg-sky-100 text-sky-900 dark:bg-sky-400/15 dark:text-sky-200',
  'bg-emerald-100 text-emerald-900 dark:bg-emerald-400/15 dark:text-emerald-200',
  'bg-amber-100 text-amber-900 dark:bg-amber-400/15 dark:text-amber-200',
  'bg-rose-100 text-rose-900 dark:bg-rose-400/15 dark:text-rose-200',
  'bg-teal-100 text-teal-900 dark:bg-teal-400/15 dark:text-teal-200',
  'bg-orange-100 text-orange-900 dark:bg-orange-400/15 dark:text-orange-200',
  'bg-slate-200 text-slate-900 dark:bg-slate-400/20 dark:text-slate-200',
  'bg-lime-100 text-lime-900 dark:bg-lime-400/15 dark:text-lime-200',
];

export function tint(key: string) {
  let hash = 0;
  for (let i = 0; i < key.length; i += 1) hash = (hash * 31 + key.charCodeAt(i)) >>> 0;
  return TINTS[hash % TINTS.length];
}

export const accountName = (account: Pick<MailAccount, 'label' | 'email'>) => account.label || account.email;

const strip = (subject: string, prefix: RegExp) => subject.replace(prefix, '').trim();

export function replySubject(subject: string) {
  return `Re: ${strip(subject, /^((re|aw|sv|antw)\s*:\s*)+/i)}`;
}

export function forwardSubject(subject: string) {
  return `Fwd: ${strip(subject, /^((fwd?|wg|tr)\s*:\s*)+/i)}`;
}

/** The message as plain text, for quoting under a reply. */
export function plainBody(message: Pick<FullMessage, 'text' | 'html'>) {
  if (message.text) return message.text.replace(/\r\n?/g, '\n');
  if (!message.html) return '';
  const doc = new DOMParser().parseFromString(message.html, 'text/html');
  doc.querySelectorAll('style,script,head').forEach((n) => n.remove());
  doc.querySelectorAll('br').forEach((n) => n.replaceWith('\n'));
  doc.querySelectorAll('p,div,tr,li,h1,h2,h3,h4,blockquote').forEach((n) => n.append('\n'));
  return (doc.body.textContent ?? '').replace(/\xa0/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
}

export function quote(message: FullMessage) {
  const who = displayName(message.from);
  const when = fullDate(message.date);
  const body = plainBody(message).split('\n').map((line) => `> ${line}`).join('\n');
  return `\n\nOn ${when}, ${who} wrote:\n${body}`;
}

export function forwardHeader(message: FullMessage) {
  return [
    '',
    '',
    '---------- Forwarded message ----------',
    `From: ${message.from ? formatAddress(message.from) : ''}`,
    `Date: ${fullDate(message.date)}`,
    `Subject: ${message.subject}`,
    `To: ${formatAddresses(message.to)}`,
    ...(message.cc.length ? [`Cc: ${formatAddresses(message.cc)}`] : []),
    '',
    plainBody(message),
  ].join('\n');
}
