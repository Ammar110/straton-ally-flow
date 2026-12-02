import { useSyncExternalStore } from 'react';
import type { OutgoingAttachment } from './api';

/** What the composer starts with: empty, a reply, a forward, or a saved draft. */
export interface ComposeSeed {
  accountId?: string;
  to?: string;
  cc?: string;
  bcc?: string;
  subject?: string;
  text?: string;
  inReplyTo?: string;
  references?: string[];
  attachments?: OutgoingAttachment[];
  draft?: { folder: string; uid: number } | null;
  answering?: { folder: string; uid: number } | null;
  /** Put the cursor in the text, not in To. */
  focusBody?: boolean;
}

interface ComposeState {
  /** Changes each time the composer opens, so it starts fresh. */
  key: number;
  seed: ComposeSeed;
}

let state: ComposeState | null = null;
let counter = 0;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((listener) => listener());

const store = {
  get: () => state,
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  },
};

export function openCompose(seed: ComposeSeed = {}) {
  counter += 1;
  state = { key: counter, seed };
  emit();
}

export function closeCompose() {
  state = null;
  emit();
}

export function useCompose() {
  return useSyncExternalStore(store.subscribe, store.get, store.get);
}
