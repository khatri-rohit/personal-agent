import { parseProviderId, type ContextWindowMode, type ProviderId } from '@agent/agent-models';

import { DEFAULT_CLOUD_MODEL } from '@/features/models/resolve-model';

/** What the composer remembers in this browser: the provider, the last model of each, the window mode. */
const MODEL_KEYS: Record<ProviderId, string> = {
  cloud: 'agent:composerModel',
  local: 'agent:composerLocalModel',
  opencode: 'agent:composerOpenCodeModel',
  'opencode-go': 'agent:composerOpenCodeGoModel',
};
const PROVIDER_KEY = 'agent:composerProvider';
/** '1' = Ollama Local: how the choice was kept before there were more than two. Read only. */
const OLD_LOCAL_KEY = 'agent:composerLocal';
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

export function writeStoredProvider(provider: ProviderId): void {
  write(PROVIDER_KEY, provider);
}

/** The last model picked with this provider; '' = none. */
export function readStoredModel(provider: ProviderId): string {
  return read(MODEL_KEYS[provider]);
}

export function writeStoredModel(provider: ProviderId, model: string): void {
  if (model.trim()) write(MODEL_KEYS[provider], model.trim());
}

export function writeStoredContextWindowMode(mode: ContextWindowMode): void {
  write(CONTEXT_WINDOW_KEY, mode);
}

type StoredComposerPrefs = {
  provider: ProviderId;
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
  const provider = parseProviderId(read(PROVIDER_KEY)) ?? (read(OLD_LOCAL_KEY) === '1' ? 'local' : 'cloud');
  return {
    provider,
    model: readStoredModel(provider) || (provider === 'cloud' ? DEFAULT_CLOUD_MODEL : ''),
    contextWindowMode: read(CONTEXT_WINDOW_KEY) === 'model' ? 'model' : 'default',
  };
}
