'use client';

import { useSyncExternalStore } from 'react';

import { useLocalFeatures } from '@/lib/local-features';

/**
 * Voice is an add-on, never part of the harness path. Two things decide it:
 * whether its service runs (local-features.ts), and a per-browser opt-in in
 * Settings. Both opt-ins default OFF: no mic button, no Alt+A listener, no
 * speaker button, and the VAD / audio code is never loaded until the reader
 * turns it on.
 */

const VOICE_INPUT_KEY = 'desk-ui-voice-input';
const READ_ALOUD_KEY = 'desk-ui-read-aloud';

function read(key: string): boolean {
  try {
    return window.localStorage.getItem(key) === '1';
  } catch {
    return false;
  }
}

function write(key: string, on: boolean): void {
  try {
    window.localStorage.setItem(key, on ? '1' : '0');
  } catch {
    /* private mode: the pref lasts for this page only */
  }
  emit();
}

const listeners = new Set<() => void>();
function emit() {
  for (const listener of listeners) listener();
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  // Keep tabs in sync: toggling in one tab updates the others.
  const onStorage = (e: StorageEvent) => {
    if (e.key === VOICE_INPUT_KEY || e.key === READ_ALOUD_KEY) listener();
  };
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', onStorage);
  };
}

/** Dictation (mic button + Alt+A). Off by default. */
export function setVoiceInputPref(on: boolean): void {
  write(VOICE_INPUT_KEY, on);
}

export function useVoiceInputPref(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => read(VOICE_INPUT_KEY),
    () => false,
  );
}

/** Read-aloud speaker button on agent replies. Off by default. */
export function readReadAloudPref(): boolean {
  return read(READ_ALOUD_KEY);
}

/** Change feed for both voice prefs (this tab and others). Returns unsubscribe. */
export function onVoicePrefsChange(listener: () => void): () => void {
  return subscribe(listener);
}

export function setReadAloudPref(on: boolean): void {
  write(READ_ALOUD_KEY, on);
}

export function useReadAloudPref(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => read(READ_ALOUD_KEY),
    () => false,
  );
}

/** Effective switches: the feature works here AND the reader opted in. */
export function useVoiceInputEnabled(): boolean {
  const { dictation } = useLocalFeatures();
  const pref = useVoiceInputPref();
  return dictation !== 'off' && pref;
}

export function useReadAloudEnabled(): boolean {
  const { listen } = useLocalFeatures();
  const pref = useReadAloudPref();
  return listen && pref;
}
