import { useEffect, useSyncExternalStore } from 'react';
import type { MemoryOp } from '@agent/agent-models';

import { fetchPendingMemory } from '@/api/agent-client';

/** What waits for the user's yes. One copy: the sidebar's dot and the Memory section must agree. */
let suggestions: MemoryOp[] = [];
const listeners = new Set<() => void>();

export function refreshSuggestions(): void {
  void fetchPendingMemory().then(
    (ops) => {
      suggestions = ops;
      for (const listener of listeners) listener();
    },
    () => undefined, // the list it has stays
  );
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** They come up after a chat went quiet, so ask again when the user comes back to the tab. */
export function useSuggestions(): MemoryOp[] {
  useEffect(() => {
    refreshSuggestions();
    const onVisible = () => {
      if (document.visibilityState === 'visible') refreshSuggestions();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, []);
  return useSyncExternalStore(subscribe, () => suggestions);
}
