import { useSyncExternalStore } from 'react';

const EVENT = 'flow:chat-draft';

function storageKey(userId: string | undefined, channelId: string) {
  return `flow.chat.draft.${userId ?? 'anon'}.${channelId}`;
}

function notify() {
  window.dispatchEvent(new Event(EVENT));
}

function subscribe(listener: () => void) {
  window.addEventListener(EVENT, listener);
  window.addEventListener('storage', listener);
  return () => {
    window.removeEventListener(EVENT, listener);
    window.removeEventListener('storage', listener);
  };
}

export function readDraft(userId: string | undefined, channelId: string | undefined) {
  if (!channelId) return '';
  try {
    return localStorage.getItem(storageKey(userId, channelId)) ?? '';
  } catch {
    return '';
  }
}

export function saveDraft(userId: string | undefined, channelId: string | undefined, text: string) {
  if (!channelId) return;
  const key = storageKey(userId, channelId);
  try {
    if (text.trim()) localStorage.setItem(key, text);
    else localStorage.removeItem(key);
  } catch {
    /* a full or blocked storage only loses the draft */
  }
  notify();
}

export function clearDraft(userId: string | undefined, channelId: string | undefined) {
  if (!channelId) return;
  try {
    localStorage.removeItem(storageKey(userId, channelId));
  } catch {
    /* nothing to clear */
  }
  notify();
}

/** Ids of the conversations that have a draft saved, for the list's pencil marks. */
export function draftChannels(userId: string | undefined): string {
  const prefix = `flow.chat.draft.${userId ?? 'anon'}.`;
  const ids: string[] = [];
  try {
    for (let index = 0; index < localStorage.length; index += 1) {
      const key = localStorage.key(index);
      if (key?.startsWith(prefix)) ids.push(key.slice(prefix.length));
    }
  } catch {
    return '';
  }
  return ids.sort().join(',');
}

/** Which conversations have a draft. Changes when any draft is written or sent. */
export function useDraftChannelIds(userId: string | undefined) {
  const snapshot = useSyncExternalStore(
    subscribe,
    () => draftChannels(userId),
    () => '',
  );
  return new Set(snapshot ? snapshot.split(',') : []);
}
