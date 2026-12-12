import os from 'node:os';

import { PRODUCT } from '@agent/agent-models';
import {
  BrowserSetup,
  browserTokenFrom,
  loadConfig,
  resolveHome,
  type BrowserStatus,
} from '@agent/agent-service';

import { readSecret } from './read-secret';
import { say } from './say';

const EXTENSION_PAGE =
  'https://chromewebstore.google.com/detail/playwright-extension/mmlmfjhmonkocbjadbfplnigmagldckm';

/** `browser setup | status | remove`: let the agent use the user's own Chrome. A running server picks the change up by itself. */
export async function browserCommand(
  action: string | undefined,
  home: string | undefined,
): Promise<number> {
  const env = home ? { ...process.env, AGENT_HOME: home } : process.env;
  const setup = new BrowserSetup(resolveHome(loadConfig(env, os.homedir())));
  switch (action) {
    case 'setup':
      return setupBrowser(setup);
    case 'status':
      say(`  Browser  ${browserLine(await setup.status())}`);
      return 0;
    case 'remove': {
      const { inUse } = await setup.remove();
      say('  The saved token and the browser helper were removed.');
      if (inUse) {
        say(
          `  A running server still uses some files. Stop it, then run "${PRODUCT.command} browser remove" again.`,
        );
      }
      say('  To end the access in Chrome too, open the extension and rotate its token.');
      return 0;
    }
    default:
      throw new Error(`Use: ${PRODUCT.command} browser setup | status | remove`);
  }
}

/** One line on what is ready and what is missing. */
export function browserLine({ helper, token }: BrowserStatus): string {
  const command = `run "${PRODUCT.command} browser setup"`;
  if (helper === 'missing') return `not set up: ${command}`;
  if (helper === 'other_version') return `needs an update of its helper: ${command}`;
  return token ? 'set up (Chrome is checked at the first use)' : `no token: ${command}`;
}

async function setupBrowser(setup: BrowserSetup): Promise<number> {
  say('\n  This lets the agent use your own Chrome, with your logins.');
  say('  It asks you before it acts on a site.\n');
  say('  1. Installing the browser helper (about 19 MB).');
  await setup.install();
  say('     Done.\n');
  say('  2. Add the Playwright Extension to Chrome, if it is not there yet:');
  say(`     ${EXTENSION_PAGE}\n`);
  say('  3. Click the icon of the extension and copy its token.');
  const token = browserTokenFrom(await readSecret('     Paste it here (not shown as you type): '));
  if (!token) throw new Error('That is not a token. Copy it from the extension and try again.');
  say('\n  4. Connecting to Chrome. This can take 35 seconds.');
  try {
    await setup.connect(token);
  } catch (error) {
    say(`     ${error instanceof Error ? error.message : String(error)}`);
    say('\n  The token was not saved. Check these, then run the setup again:');
    say('  - Chrome is open, and the extension is on in its Default profile.');
    say('  - The extension is version 0.7.0 or later.');
    say('  - You copied the current token.');
    return 1;
  }
  say('     Connected, and the token is saved.\n');
  say('  Turn on "Browser tool" in the chat to use it.\n');
  return 0;
}
