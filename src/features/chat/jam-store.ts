import { useSyncExternalStore } from 'react';
import { confirmDialog } from '@/components/ui/confirm-dialog';
import type { JamTarget } from './jam-api';

/** The Jam this person is in. Outside the pages, so it goes on while they use the rest of Flow. */
export interface JamState {
  target: JamTarget;
  /** Over the whole page, or a small window. */
  expanded: boolean;
  /** The call is up. Others see a headphone next to the name only then. */
  connected: boolean;
}

let state: JamState | null = null;
const listeners = new Set<() => void>();
const update = (next: JamState | null) => {
  state = next;
  listeners.forEach((l) => l());
};

export const jamStore = {
  get: () => state,
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  },
};

/** Opens a Jam, or brings the one that is going on to the front. False: the person stays in another one. */
export function startJam(target: JamTarget): boolean {
  if (state && state.target.channelId === target.channelId) {
    update({ ...state, expanded: true });
    return true;
  }
  if (state) {
    void confirmDialog({
      title: 'Switch Jams?',
      description: `You are in the Jam in ${state.target.title}. Leave it and open the one in ${target.title}?`,
      confirmLabel: 'Switch Jam',
    }).then((ok) => {
      if (ok) update({ target, expanded: true, connected: false });
    });
    return false;
  }
  update({ target, expanded: true, connected: false });
  return true;
}

export function expandJam(expanded: boolean) {
  if (state && state.expanded !== expanded) update({ ...state, expanded });
}

/** An older Jam may report its end late. That must not end the one that followed it. */
export function leaveJam(target: JamTarget) {
  if (state?.target === target) update(null);
}

export function setJamConnected(target: JamTarget, connected: boolean) {
  if (state?.target === target && state.connected !== connected) update({ ...state, connected });
}

/** For those who do not care whether it is minimized. */
export const useJamOpen = () => useSyncExternalStore(jamStore.subscribe, () => state !== null, () => false);
export const useJam = () => useSyncExternalStore(jamStore.subscribe, jamStore.get, () => null);
