import type { ContextWindowMode, OllamaEndpoint } from '@agent/agent-models';

import { DEFAULT_CLOUD_MODEL } from '@/features/models/resolve-model';

/** What the composer remembers in this browser: the provider, the last model of each, the window mode. */
const MODEL_KEYS: Record<OllamaEndpoint, string> = {
  cloud: 'agent:composerModel',
  local: 'agent:composerLocalModel',
};
const LOCAL_MODE_KEY = 'agent:composerLocal';
const CONTEXT_WINDOW_KEY = 'agent:composerContextWindow';

function read(key: string): string {
  try {
    return localStorage.getItem(key)?.trim() ?? '';
  } catch {
    return '';
  }
}

function write(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* quota / private mode */
  }
}

export function writeStoredProvider(provider: OllamaEndpoint): void {
  write(LOCAL_MODE_KEY, provider === 'local' ? '1' : '0');
}

/** The last model picked with this provider; '' = none. */
export function readStoredModel(provider: OllamaEndpoint): string {
  return read(MODEL_KEYS[provider]);
}

export function writeStoredModel(provider: OllamaEndpoint, model: string): void {
  if (model.trim()) write(MODEL_KEYS[provider], model.trim());
}

export function writeStoredContextWindowMode(mode: ContextWindowMode): void {
  write(CONTEXT_WINDOW_KEY, mode);
}

export type StoredComposerPrefs = {
  provider: OllamaEndpoint;
  model: string;
  /** For new threads; a thread's stored mode wins once it has one. */
  contextWindowMode: ContextWindowMode;
};

export const DEFAULT_COMPOSER_PREFS: StoredComposerPrefs = {
  provider: 'cloud',
  model: DEFAULT_CLOUD_MODEL,
  contextWindowMode: 'default',
};

export function readStoredComposerPrefs(): StoredComposerPrefs {
  const provider = read(LOCAL_MODE_KEY) === '1' ? 'local' : 'cloud';
  return {
    provider,
    model: readStoredModel(provider) || (provider === 'cloud' ? DEFAULT_CLOUD_MODEL : ''),
    contextWindowMode: read(CONTEXT_WINDOW_KEY) === 'model' ? 'model' : 'default',
  };
}
