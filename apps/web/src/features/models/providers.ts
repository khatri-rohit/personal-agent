import {
  errorText,
  isOpenCode,
  type ListedModel,
  type OllamaStatus,
  type OpenCodeStatus,
  type ProviderId,
} from '@agent/agent-models';
import { useEffect, useSyncExternalStore } from 'react';

import { fetchModels, fetchOllamaStatus, fetchOpenCodeStatus } from '@/api/agent-client';

/**
 * The providers a chat can use: how each is connected, and the models it
 * offers now. One copy for the whole page, so the composer, the model picker
 * and Settings always agree.
 */
export type ProviderStatus = {
  ollama: OllamaStatus;
  openCode: OpenCodeStatus;
};

export type ModelList = {
  models: ListedModel[];
  /** The list arrived: a model missing from it is not offered. */
  loaded: boolean;
  loading: boolean;
  /** Why there is no list. */
  error: string | null;
};

type Providers = {
  /** Null until the server answered. */
  status: ProviderStatus | null;
  lists: Record<ProviderId, ModelList>;
};

const NO_LIST: ModelList = { models: [], loaded: false, loading: false, error: null };

let state: Providers = {
  status: null,
  lists: { cloud: NO_LIST, local: NO_LIST, opencode: NO_LIST, 'opencode-go': NO_LIST },
};
const listeners = new Set<() => void>();
/** The newest request per provider: an answer to an older one (the previous address) is dropped. */
const newest: Record<ProviderId, number> = { cloud: 0, local: 0, opencode: 0, 'opencode-go': 0 };

function set(next: Providers): void {
  state = next;
  for (const listener of listeners) listener();
}

function setList(provider: ProviderId, list: ModelList): void {
  set({ ...state, lists: { ...state.lists, [provider]: list } });
}

/** Ask the provider for its models again. The list it has stays up meanwhile. */
export async function refreshModels(provider: ProviderId): Promise<ModelList> {
  const request = ++newest[provider];
  setList(provider, { ...state.lists[provider], loading: true });
  let list: ModelList;
  try {
    list = { models: await fetchModels(provider), loaded: true, loading: false, error: null };
  } catch (error) {
    list = { ...NO_LIST, error: errorText(error) };
  }
  if (request === newest[provider]) setList(provider, list);
  return list;
}

/** Take the server's answer, and reload the models of a provider whose connection changed. */
export function setProviderStatus(change: Partial<ProviderStatus>): void {
  const before = state.status;
  if (!before) return refreshProviders();
  const status = { ...before, ...change };
  set({ ...state, status });
  if (before.ollama.cloud.connected !== status.ollama.cloud.connected) void refreshModels('cloud');
  if (before.ollama.local.url !== status.ollama.local.url) {
    // Another server: the old one's models are not offered there.
    setList('local', NO_LIST);
    void refreshModels('local');
  }
  if (before.openCode.source !== status.openCode.source) {
    void refreshModels('opencode');
    void refreshModels('opencode-go');
  }
}

/** Ask the server again: a key can also change in a terminal (`auth login`). */
export function refreshProviders(): void {
  Promise.all([fetchOllamaStatus(), fetchOpenCodeStatus()]).then(
    ([ollama, openCode]) => {
      if (state.status) setProviderStatus({ ollama, openCode });
      else set({ ...state, status: { ollama, openCode } });
    },
    () => undefined,
  );
}

/** What is missing before this provider can be used, in two or three words; null = ready, or not known yet. */
export function providerNeeds(status: ProviderStatus | null, provider: ProviderId): string | null {
  if (!status || provider === 'local') return null;
  if (!isOpenCode(provider)) return status.ollama.cloud.connected ? null : 'Needs an API key';
  if (status.openCode.source === null) return 'Needs an API key';
  return provider === 'opencode-go' && status.openCode.go === 'none' ? 'No Go plan' : null;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useProviderStatus(): ProviderStatus | null {
  const status = useSyncExternalStore(subscribe, () => state.status);
  useEffect(() => {
    if (!state.status) refreshProviders();
  }, []);
  return status;
}

export function useModelList(provider: ProviderId): ModelList {
  const list = useSyncExternalStore(subscribe, () => state.lists[provider]);
  useEffect(() => {
    if (state.lists[provider] === NO_LIST) void refreshModels(provider);
  }, [provider]);
  return list;
}
