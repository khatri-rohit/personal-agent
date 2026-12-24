import { useSyncExternalStore } from 'react';

export type SettingsSection = 'general' | 'models' | 'usage' | 'profile' | 'memory';

export type ShownSettings = {
  section: SettingsSection;
  /** What the user must do there, when the page opened it and not they. */
  why: string | null;
};

/** Null while the window is closed. Any part of the page can open it where it is needed. */
let shown: ShownSettings | null = null;
const listeners = new Set<() => void>();

export function openSettings(section: SettingsSection, why: string | null = null): void {
  shown = { section, why };
  for (const listener of listeners) listener();
}

/** What the page asked for is done. The window stays as it is, open or closed. */
export function clearSettingsReason(): void {
  if (!shown?.why) return;
  shown = { ...shown, why: null };
  for (const listener of listeners) listener();
}

export function closeSettings(): void {
  shown = null;
  for (const listener of listeners) listener();
}

export function useShownSettings(): ShownSettings | null {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => shown,
    () => null,
  );
}
