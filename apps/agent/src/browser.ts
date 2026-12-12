import os from 'node:os';
import { createInterface } from 'node:readline/promises';

import { PRODUCT } from '@agent/agent-models';
import {
  BrowserSetup,
  browserTokenFrom,
  EXTENSION_ID,
  EXTENSION_MIN_VERSION,
  findExtensionProfiles,
  loadConfig,
  resolveHome,
  type BrowserStatus,
  type FoundProfile,
} from '@agent/agent-service';

import { readSecret } from './read-secret';
import { say } from './say';

const EXTENSION_PAGE = `https://chromewebstore.google.com/detail/playwright-extension/${EXTENSION_ID}`;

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

function nameOf({ browser, name, directory }: FoundProfile): string {
  const product = browser === 'chrome' ? 'Chrome' : 'Edge';
  return `${product}, profile "${name}"${name === directory ? '' : ` (${directory})`}`;
}

/** What the user must do before the extension works in this profile. */
function fixFor(profile: FoundProfile): string {
  const page = profile.browser === 'chrome' ? 'chrome://extensions' : 'edge://extensions';
  return profile.problem === 'turned_off'
    ? `it is turned off. Open ${page} in that profile and turn it on.`
    : `it is too old (${EXTENSION_MIN_VERSION} or later is needed). Open ${page} in that profile, turn on Developer mode and choose Update.`;
}

/**
 * The profile to use: the only one where the extension works, or the user's
 * pick. Null, with the reason said, when there is none. The connection test
 * after it is the proof; this only saves the user a wait that cannot succeed.
 */
async function pickProfile(): Promise<FoundProfile | null> {
  const all = findExtensionProfiles();
  if (all.length === 0) {
    say('     No profile has it. Open the profile that the agent should use and add it there:');
    say(`     ${EXTENSION_PAGE}`);
    return null;
  }
  for (const profile of all) {
    if (profile.problem) say(`     Not usable in ${nameOf(profile)}: ${fixFor(profile)}`);
  }
  const found = all.filter((profile) => profile.problem === null);
  const [first] = found;
  if (!first) return null;
  if (found.length === 1) {
    say(`     Found in ${nameOf(first)}.\n`);
    return first;
  }
  say('     Found in more than one profile. The agent gets the logins of the one you choose:');
  found.forEach((profile, index) =>
    say(`       ${index + 1}. ${nameOf(profile)}${profile.lastUsed ? ', used last' : ''}`),
  );
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = (await terminal.question('     Which one should the agent use? [1] ')).trim();
    const picked = found[answer === '' ? 0 : Number(answer) - 1];
    if (!picked) throw new Error(`Answer with a number from 1 to ${found.length}.`);
    say('');
    return picked;
  } finally {
    terminal.close();
  }
}

async function setupBrowser(setup: BrowserSetup): Promise<number> {
  say('\n  This lets the agent use your own Chrome, with your logins.');
  say('  It asks you before it acts on a site.\n');
  say('  1. Installing the browser helper (about 19 MB).');
  await setup.install();
  say('     Done.\n');
  say('  2. Looking for the Playwright Extension in Chrome and Edge.');
  const profile = await pickProfile();
  if (!profile) {
    say('\n  Then run the setup again.');
    return 1;
  }
  say(`  3. Open ${nameOf(profile)}, and click the icon of the Playwright Extension.`);
  say('     It shows a line like this:');
  say('       PLAYWRIGHT_MCP_EXTENSION_TOKEN=AbC123...');
  say('     Copy the whole line. The part after "=" alone works too.');
  say('     Take it from this profile: each profile has its own token.');
  const token = browserTokenFrom(await readSecret('     Paste it here, then press Enter (nothing is shown): '));
  if (!token) {
    throw new Error(
      'That is not the token. Copy the line that starts with PLAYWRIGHT_MCP_EXTENSION_TOKEN= from the extension, and run the setup again.',
    );
  }
  say('\n  4. Connecting. This can take 35 seconds.');
  try {
    await setup.connect({
      token,
      profile: { browser: profile.browser, directory: profile.directory },
    });
  } catch (error) {
    say(`     ${error instanceof Error ? error.message : String(error)}`);
    say('\n  The token was not saved. Check these, then run the setup again:');
    say(`  - You copied the token from ${nameOf(profile)}. A token of another profile or browser does not work.`);
    say('  - The token is the current one: "Rotate token" in the extension makes a new one.');
    say('  - The extension is turned on there.');
    return 1;
  }
  say('     Connected, and the token is saved.\n');
  say('  Turn on "Browser tool" in the chat to use it.\n');
  return 0;
}
