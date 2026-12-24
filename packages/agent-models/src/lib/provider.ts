/** Who runs a chat's model. A model is named by the pair: provider and model id. */

import type { ThreadKind } from './thread';

/** `cloud` and `local` are Ollama's: the names saved files have always used. The others are OpenCode's own names. */
export const PROVIDER_IDS = ['cloud', 'local', 'opencode', 'opencode-go'] as const;

export type ProviderId = (typeof PROVIDER_IDS)[number];
export type OllamaId = Extract<ProviderId, 'cloud' | 'local'>;
export type OpenCodeId = Exclude<ProviderId, OllamaId>;

export const PROVIDER_NAMES: Readonly<Record<ProviderId, string>> = {
  cloud: 'Ollama Cloud',
  local: 'Ollama Local',
  opencode: 'OpenCode',
  'opencode-go': 'OpenCode Go',
};

export function parseProviderId(value: unknown): ProviderId | undefined {
  return PROVIDER_IDS.find((id) => id === value);
}

export function isOpenCode(provider: ProviderId): provider is OpenCodeId {
  return provider === 'opencode' || provider === 'opencode-go';
}

/**
 * Why a provider cannot be used in this kind of chat, or null. OpenCode sells
 * Go for coding agents only; whether general chat is allowed, it does not say.
 */
export function providerRefusal(provider: ProviderId, kind: ThreadKind): string | null {
  return provider === 'opencode-go' && kind === 'home'
    ? 'OpenCode Go is for coding agents: use it in a workspace chat. In Home, pick OpenCode or Ollama.'
    : null;
}
