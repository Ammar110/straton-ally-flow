import { useSyncExternalStore } from 'react';

/** Which Mail panel is open: the settings dialog (on a tab), or the shortcuts. */
export type SettingsTab = 'signatures' | 'templates' | 'categories' | 'contacts' | 'rules' | 'later';

interface UiState {
  settings: SettingsTab | null;
  shortcuts: boolean;
}

let state: UiState = { settings: null, shortcuts: false };
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((listener) => listener());

const store = {
  get: () => state,
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  },
};

export function openSettings(tab: SettingsTab = 'signatures') {
  state = { ...state, settings: tab };
  emit();
}

export function closeSettings() {
  state = { ...state, settings: null };
  emit();
}

export function openShortcuts() {
  state = { ...state, shortcuts: true };
  emit();
}

export function closeShortcuts() {
  state = { ...state, shortcuts: false };
  emit();
}

export function useMailUi() {
  return useSyncExternalStore(store.subscribe, store.get, store.get);
}
