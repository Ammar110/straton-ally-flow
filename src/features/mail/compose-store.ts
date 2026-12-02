import { useSyncExternalStore } from 'react';
import type { OutgoingAttachment } from './api';

/** What a composer starts with: empty, a reply, a forward, a draft or a template. */
export interface ComposeSeed {
  accountId?: string;
  /** new, reply or forward, so the right signature is added by itself. */
  kind?: 'new' | 'reply' | 'forward' | 'draft';
  to?: string;
  cc?: string;
  bcc?: string;
  subject?: string;
  /** Plain text, as a reply and a forward start. */
  text?: string;
  /** HTML, when a draft or a template already has it. */
  html?: string;
  inReplyTo?: string;
  references?: string[];
  attachments?: OutgoingAttachment[];
  draft?: { folder: string; uid: number } | null;
  answering?: { folder: string; uid: number } | null;
  /** Put the cursor in the text, not in To. */
  focusBody?: boolean;
}

export interface ComposeWindow {
  id: number;
  seed: ComposeSeed;
  minimized: boolean;
  expanded: boolean;
}

let state: ComposeWindow[] = [];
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

/** Opens another composer; several can be open at once, as in Outlook. */
export function openCompose(seed: ComposeSeed = {}) {
  counter += 1;
  state = [...state, { id: counter, seed, minimized: false, expanded: false }];
  emit();
}

export function closeCompose(id: number) {
  state = state.filter((window) => window.id !== id);
  emit();
}

export function setComposeMinimized(id: number, minimized: boolean) {
  state = state.map((window) => (window.id === id ? { ...window, minimized } : window));
  emit();
}

export function setComposeExpanded(id: number, expanded: boolean) {
  state = state.map((window) => (window.id === id ? { ...window, expanded } : window));
  emit();
}

export function useCompose() {
  return useSyncExternalStore(store.subscribe, store.get, store.get);
}
