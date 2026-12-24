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
  /** Null until the server answered. Each on its own: a slow OpenCode must not hold back Ollama. */
  ollama: OllamaStatus | null;
  openCode: OpenCodeStatus | null;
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
  status: ProviderStatus;
  lists: Record<ProviderId, ModelList>;
};

const NO_LIST: ModelList = { models: [], loaded: false, loading: false, error: null };

let state: Providers = {
  status: { ollama: null, openCode: null },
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
  const { ollama, openCode } = state.status;
  set({ ...state, status: { ...state.status, ...change } });
  if (ollama && change.ollama) {
    if (ollama.cloud.connected !== change.ollama.cloud.connected) void refreshModels('cloud');
    if (ollama.local.url !== change.ollama.local.url) {
      // Another server: the old one's models are not offered there.
      setList('local', NO_LIST);
      void refreshModels('local');
    }
  }
  if (openCode && change.openCode && openCode.source !== change.openCode.source) {
    void refreshModels('opencode');
    void refreshModels('opencode-go');
  }
}

/** Ask the server again: a key can also change in a terminal (`auth login`). */
export function refreshProviders(): void {
  fetchOllamaStatus().then((ollama) => setProviderStatus({ ollama }), () => undefined);
  fetchOpenCodeStatus().then((openCode) => setProviderStatus({ openCode }), () => undefined);
}

/** What is missing before this provider can be used, in two or three words; null = ready, or not known yet. */
export function providerNeeds({ ollama, openCode }: ProviderStatus, provider: ProviderId): string | null {
  if (provider === 'local') return null;
  if (!isOpenCode(provider)) return ollama && !ollama.cloud.connected ? 'Needs an API key' : null;
  if (!openCode) return null;
  if (openCode.source === null) return 'Needs an API key';
  return provider === 'opencode-go' && openCode.go === 'none' ? NO_GO_PLAN : null;
}

/** Only OpenCode's own page can change that, so there is nothing to set up here. */
export const NO_GO_PLAN = 'Your key has no Go plan';

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useProviderStatus(): ProviderStatus {
  const status = useSyncExternalStore(subscribe, () => state.status);
  useEffect(() => {
    if (!state.status.ollama || !state.status.openCode) refreshProviders();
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
