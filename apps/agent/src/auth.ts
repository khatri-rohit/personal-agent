/** Terminal commands to connect and manage the Ollama account. */
import os from 'node:os';

import { PRODUCT } from '@agent/agent-models';
import { loadConfig, OllamaConnection, resolveHome } from '@agent/agent-service';

import { readSecret } from './read-secret';
import { say } from './say';

/** `auth login | list | logout`: the Ollama key from the terminal. A running server picks the change up by itself. */
export async function authCommand(action: string | undefined, home: string | undefined): Promise<number> {
  const env = home ? { ...process.env, AGENT_HOME: home } : process.env;
  const config = loadConfig(env, os.homedir());
  const ollama = new OllamaConnection(config, resolveHome(config));
  switch (action) {
    case 'login': {
      say('  Create a key at https://ollama.com/settings/keys');
      await ollama.connect(await readSecret('  Ollama key (not shown as you type): '));
      say('  Connected.');
      warnAboutEnvironmentKey(ollama);
      return 0;
    }
    case 'logout':
      await ollama.disconnect();
      say('  The saved Ollama key was removed.');
      warnAboutEnvironmentKey(ollama);
      return 0;
    case 'list': {
      const { source, url } = ollama.status().cloud;
      const how = { environment: 'key from OLLAMA_API_KEY', saved: 'saved key' };
      say(`  Ollama  ${source ? `${how[source]}, for ${url}` : 'not connected'}`);
      return 0;
    }
    default:
      throw new Error(`Use: ${PRODUCT.command} auth login | list | logout`);
  }
}

function warnAboutEnvironmentKey(ollama: OllamaConnection): void {
  if (ollama.status().cloud.source === 'environment') say('  Note: OLLAMA_API_KEY is set, and is used instead of a saved key.');
}
