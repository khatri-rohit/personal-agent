import { useSyncExternalStore } from 'react';
import { NO_LOCAL_FEATURES, type LocalFeatures } from '@agent/agent-models';

import { fetchLocalFeatures } from '@/api/agent-client';

/**
 * The optional features that work right now (voice, System 1). The server
 * checks the services; this asks it again while the page is in view, so
 * starting or stopping one shows without a reload. Absent until it answered.
 */
const POLL_MS = 15_000;

let features: LocalFeatures = NO_LOCAL_FEATURES;
let timer: number | undefined;
const listeners = new Set<() => void>();

function browserDictates(): boolean {
  return 'SpeechRecognition' in window || 'webkitSpeechRecognition' in window;
}

/** Ask now: a call to one of the services just failed. */
export function refreshLocalFeatures(): void {
  if (document.hidden) return;
  fetchLocalFeatures().then(
    (next) => {
      if (next.dictation === 'browser' && !browserDictates()) next = { ...next, dictation: 'off' };
      const same = (Object.keys(next) as Array<keyof LocalFeatures>).every((key) => next[key] === features[key]);
      if (same) return;
      features = next;
      for (const listener of listeners) listener();
    },
    () => undefined, // The server is away: the last answer stands.
  );
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (listeners.size === 1) {
    refreshLocalFeatures();
    timer = window.setInterval(refreshLocalFeatures, POLL_MS);
    document.addEventListener('visibilitychange', refreshLocalFeatures);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    window.clearInterval(timer);
    document.removeEventListener('visibilitychange', refreshLocalFeatures);
  };
}

export function useLocalFeatures(): LocalFeatures {
  return useSyncExternalStore(subscribe, () => features);
}
