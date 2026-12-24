import { useSyncExternalStore } from 'react';

export type SettingsSection = 'general' | 'models' | 'usage' | 'profile' | 'memory';

/** The section shown, or null while the window is closed. Any part of the page can open it where it is needed. */
let shown: SettingsSection | null = null;
const listeners = new Set<() => void>();

export function openSettings(section: SettingsSection): void {
  shown = section;
  for (const listener of listeners) listener();
}

export function closeSettings(): void {
  shown = null;
  for (const listener of listeners) listener();
}

export function useSettingsSection(): SettingsSection | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => shown,
    () => null,
  );
}
