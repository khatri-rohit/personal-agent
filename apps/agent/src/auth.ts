/** Terminal commands to connect and manage the provider accounts. */
import os from 'node:os';

import { PRODUCT } from '@agent/agent-models';
import {
  connectProviders,
  loadConfig,
  resolveHome,
  type GoPlan,
} from '@agent/agent-service';

import { readSecret } from './read-secret';
import { say } from './say';

type Account = {
  name: string;
  variable: string;
  keysUrl: string;
  source: () => 'environment' | 'saved' | null;
  url: () => string;
  /** Checks the key, saves it, and says what it gives. */
  connect: (key: string) => Promise<string>;
  disconnect: () => Promise<void>;
};

const GO_PLAN_TEXT: Record<Exclude<GoPlan, null> | 'unknown', string> = {
  active: 'Connected: pay as you go, and your Go plan.',
  none: 'Connected: pay as you go. This key has no Go plan.',
  unknown: 'Connected: pay as you go. OpenCode did not say whether there is a Go plan.',
};

/**
 * `auth login | logout [ollama | opencode]`, `auth list`: the keys from the
 * terminal. Without a name it is Ollama. A running server picks the change up
 * by itself.
 */
export async function authCommand(
  action: string | undefined,
  provider: string | undefined,
  home: string | undefined,
  productVersion: string | null,
): Promise<number> {
  const env = home ? { ...process.env, AGENT_HOME: home } : process.env;
  const config = loadConfig(env, os.homedir());
  const { ollama, openCode } = connectProviders(config, resolveHome(config), productVersion);
  const accounts: Record<string, Account> = {
    ollama: {
      name: 'Ollama',
      variable: 'OLLAMA_API_KEY',
      keysUrl: 'https://ollama.com/settings/keys',
      source: () => ollama.status().cloud.source,
      url: () => ollama.status().cloud.url,
      connect: async (key) => {
        await ollama.connect(key);
        return 'Connected.';
      },
      disconnect: () => ollama.disconnect(),
    },
    opencode: {
      name: 'OpenCode',
      variable: 'OPENCODE_API_KEY',
      keysUrl: 'https://opencode.ai/console, under API keys',
      source: () => openCode.status().source,
      url: () => openCode.status().url,
      connect: async (key) => GO_PLAN_TEXT[(await openCode.connect(key)) ?? 'unknown'],
      disconnect: () => openCode.disconnect(),
    },
  };
  const usage = `Use: ${PRODUCT.command} auth login | logout [ollama | opencode], or auth list`;
  const account = accounts[provider ?? 'ollama'];
  if (!account) throw new Error(usage);

  switch (action) {
    case 'login': {
      say(`  Create a key at ${account.keysUrl}`);
      const key = await readSecret(`  ${account.name} key (not shown as you type): `);
      say(`  ${await account.connect(key)}`);
      warnAboutEnvironmentKey(account);
      return 0;
    }
    case 'logout':
      await account.disconnect();
      say(`  The saved ${account.name} key was removed.`);
      warnAboutEnvironmentKey(account);
      return 0;
    case 'list':
      for (const { name, variable, source, url } of Object.values(accounts)) {
        const from = source();
        const how = from === 'environment' ? `key from ${variable}` : 'saved key';
        say(`  ${name.padEnd(9)} ${from ? `${how}, for ${url()}` : 'not connected'}`);
      }
      return 0;
    default:
      throw new Error(usage);
  }
}

function warnAboutEnvironmentKey({ variable, source }: Account): void {
  if (source() === 'environment') say(`  Note: ${variable} is set, and is used instead of a saved key.`);
}
