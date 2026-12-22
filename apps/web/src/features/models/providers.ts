import { errorText } from '@agent/agent-models';
import { useEffect, useSyncExternalStore } from 'react';
import type { OllamaEndpoint, OllamaListedModel, OllamaStatus } from '@agent/agent-models';

import { fetchModels, fetchOllamaStatus } from '@/api/agent-client';

/**
 * The providers a chat can use: how each is connected, and the models it
 * offers now. One copy for the whole page, so the composer, the model picker
 * and Settings always agree.
 */
export const PROVIDER_NAMES: Record<OllamaEndpoint, string> = { cloud: 'Ollama Cloud', local: 'Ollama Local' };

export type ModelList = {
  models: OllamaListedModel[];
  /** The list arrived: a model missing from it is not offered. */
  loaded: boolean;
  loading: boolean;
  /** Why there is no list. */
  error: string | null;
};

type Providers = {
  /** Null until the server answered. */
  status: OllamaStatus | null;
  lists: Record<OllamaEndpoint, ModelList>;
};

const NO_LIST: ModelList = { models: [], loaded: false, loading: false, error: null };

let state: Providers = { status: null, lists: { cloud: NO_LIST, local: NO_LIST } };
const listeners = new Set<() => void>();
/** The newest request per provider: an answer to an older one (the previous address) is dropped. */
const newest: Record<OllamaEndpoint, number> = { cloud: 0, local: 0 };

function set(next: Providers): void {
  state = next;
  for (const listener of listeners) listener();
}

function setList(provider: OllamaEndpoint, list: ModelList): void {
  set({ ...state, lists: { ...state.lists, [provider]: list } });
}

/** Ask the provider for its models again. The list it has stays up meanwhile. */
export async function refreshModels(provider: OllamaEndpoint): Promise<ModelList> {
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
export function setProviderStatus(status: OllamaStatus): void {
  const before = state.status;
  set({ ...state, status });
  if (!before) return;
  if (before.cloud.connected !== status.cloud.connected) void refreshModels('cloud');
  if (before.local.url !== status.local.url) {
    // Another server: the old one's models are not offered there.
    setList('local', NO_LIST);
    void refreshModels('local');
  }
}

/** Ask the server again: the key can also change in a terminal (`auth login`). */
export function refreshProviders(): void {
  fetchOllamaStatus().then(setProviderStatus, () => undefined);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useProviderStatus(): OllamaStatus | null {
  const status = useSyncExternalStore(subscribe, () => state.status);
  useEffect(() => {
    if (!state.status) refreshProviders();
  }, []);
  return status;
}

export function useModelList(provider: OllamaEndpoint): ModelList {
  const list = useSyncExternalStore(subscribe, () => state.lists[provider]);
  useEffect(() => {
    if (state.lists[provider] === NO_LIST) void refreshModels(provider);
  }, [provider]);
  return list;
}
