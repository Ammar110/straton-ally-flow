import { useEffect, useState } from 'react';
import type { OfficeKind, OfficeRole } from './types';

export const KIND_LABEL: Record<OfficeKind, string> = { doc: 'Doc', sheet: 'Sheet' };
export const KIND_PATH: Record<OfficeKind, string> = { doc: 'docs', sheet: 'sheets' };

export const ROLE_LABEL: Record<OfficeRole, string> = {
  owner: 'Owner',
  manager: 'Can manage',
  editor: 'Can edit',
  viewer: 'Can view',
};

export function officeHref(kind: OfficeKind, id: string): string {
  return `/office/${KIND_PATH[kind]}/${id}`;
}

export const canEdit = (role: OfficeRole | null | undefined) => role === 'owner' || role === 'manager' || role === 'editor';
export const canManage = (role: OfficeRole | null | undefined) => role === 'owner' || role === 'manager';

/** How long an edit lease lasts in the database, and how often the open editor renews it. */
export const LEASE_RENEW_MS = 20_000;
/** Read-only views check for a newer version this often. */
export const STATUS_POLL_MS = 8_000;
/** Autosave waits this long after the last change. */
export const AUTOSAVE_DELAY_MS = 1_500;

/** A file name for downloads: the title without characters Windows or macOS reject. */
export function fileName(title: string, extension: string): string {
  const base = title.replace(/[\\/:*?"<>|\p{Cc}]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 120) || 'Untitled';
  return `${base}.${extension}`;
}

export function titleFromFileName(name: string): string {
  return name.replace(/\.[^.]+$/, '').trim().slice(0, 200) || 'Untitled';
}

export function downloadBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function formatBytes(bytes: number): string {
  if (!bytes) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** "Just now", "5 min ago", "Yesterday", or a date. */
export function relativeTime(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return '';
  const then = Date.parse(iso);
  const seconds = Math.round((now - then) / 1000);
  if (seconds < 45) return 'Just now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const date = new Date(then);
  const today = new Date(now);
  const yesterday = new Date(now - 86_400_000);
  if (date.toDateString() === yesterday.toDateString()) return 'Yesterday';
  return date.toLocaleDateString(undefined, date.getFullYear() === today.getFullYear()
    ? { month: 'short', day: 'numeric' }
    : { year: 'numeric', month: 'short', day: 'numeric' });
}

/** Postgres error codes the Office RPCs use. */
export const DB_ERRORS = {
  conflict: '40001',
  locked: '55P03',
  tooLarge: '54000',
  denied: '42501',
  missing: 'P0002',
} as const;

export class OfficeError extends Error {
  constructor(message: string, readonly code?: string) {
    super(message);
    this.name = 'OfficeError';
  }
}

const PHONE_QUERY = '(max-width: 767px)';

/**
 * Phone width, right from the first render. (Flow's useIsMobile starts out false,
 * which would let a phone take the edit lease before it knows it is a phone.)
 */
export function usePhone(): boolean {
  const [phone, setPhone] = useState(() => typeof window !== 'undefined' && window.matchMedia(PHONE_QUERY).matches);
  useEffect(() => {
    const query = window.matchMedia(PHONE_QUERY);
    const onChange = () => setPhone(query.matches);
    query.addEventListener('change', onChange);
    onChange();
    return () => query.removeEventListener('change', onChange);
  }, []);
  return phone;
}
