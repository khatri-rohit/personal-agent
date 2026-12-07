import os from 'node:os';

import { PRODUCT } from '@agent/agent-models';
import { loadConfig, OllamaConnection, resolveHome } from '@agent/agent-service';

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

/** One line from the terminal without showing it, or from a pipe. */
async function readSecret(prompt: string): Promise<string> {
  const { stdin, stdout } = process;
  if (!stdin.isTTY) {
    let piped = '';
    for await (const chunk of stdin) piped += String(chunk);
    return piped.split(/\r?\n/, 1)[0] ?? '';
  }
  stdout.write(prompt);
  stdin.setRawMode(true);
  stdin.setEncoding('utf8');
  let typed = '';
  try {
    for await (const chunk of stdin) {
      for (const char of String(chunk)) {
        if (char === '\r' || char === '\n') return typed;
        if (char === '\u0003') throw new Error('Cancelled.');
        if (char === '\u007f' || char === '\b') typed = typed.slice(0, -1);
        else if (char >= ' ') typed += char;
      }
    }
    return typed;
  } finally {
    stdin.setRawMode(false);
    stdin.pause();
    stdout.write('\n');
  }
}
