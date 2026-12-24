/** Every provider this process can reach. Core asks here for an address and a key, at each call. */

import { configureProviders } from '@agent/agent-core';
import { isOpenCode, type ProviderId } from '@agent/agent-models';

import type { AgentConfig } from '../config';
import { OllamaConnection } from './ollama-connection';
import { OpenCodeConnection } from './opencode-connection';

export type Connections = Readonly<{
  ollama: OllamaConnection;
  openCode: OpenCodeConnection;
}>;

export function connectProviders(
  config: Pick<AgentConfig, 'ollama' | 'openCode'>,
  home: string,
  productVersion: string | null,
): Connections {
  const ollama = new OllamaConnection(config, home);
  const openCode = new OpenCodeConnection(config, home, productVersion);
  configureProviders((provider) => (isOpenCode(provider) ? openCode.access(provider) : ollama.access(provider)));
  return { ollama, openCode };
}

/** Whether a send can be tried. Ollama Local has no account: its address answers or it does not. */
export function isConnected({ ollama, openCode }: Connections, provider: ProviderId): boolean {
  if (provider === 'local') return true;
  return isOpenCode(provider) ? openCode.key() !== undefined : ollama.status().cloud.connected;
}
