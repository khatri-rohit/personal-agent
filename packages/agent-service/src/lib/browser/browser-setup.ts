import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import {
  mkdir,
  mkdtemp,
  readdir,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import path from 'node:path';

import { BROWSER_LIMITS, PRODUCT } from '@agent/agent-models';

import { ServiceError } from '../errors';
import { writeFileAtomic } from '../platform/atomic-write';
import { bundledHelperCli, type LaunchAnswer } from './browser-launch';
import { isBrowserProfile, type BrowserProfile } from './browser-profiles';
import { createBrowserSession } from './browser-session';

/** The Playwright helper this harness was written for. The same version is the repo's development dependency. */
export const BROWSER_HELPER = {
  package: '@playwright/mcp',
  version: '0.0.87',
} as const;

/** The extension's token. Apart from credentials.json, which disconnecting Ollama deletes. */
export const BROWSER_TOKEN_FILE = 'browser.json';
const TOKEN_VARIABLE = 'PLAYWRIGHT_MCP_EXTENSION_TOKEN';

/** A setup that died left its folder; a younger one can belong to a setup that still runs. */
const STALE_INSTALL_MS = 60 * 60_000;

/** What setup saves. A token belongs to one browser profile, so they stay together. */
type Connection = { token: string; profile: BrowserProfile };

export type BrowserStatus = {
  /** `other_version`: one is installed, but this version of the harness needs another. */
  helper: 'ready' | 'missing' | 'other_version';
  /** The user saved the extension's token. */
  token: boolean;
};

/**
 * What the user pasted: the token alone, or the whole line that the extension
 * copies (`PLAYWRIGHT_MCP_EXTENSION_TOKEN=…`), also as a line of a JSON
 * config. Null when it is none of these.
 */
export function browserTokenFrom(pasted: string): string | null {
  const token = pasted
    .trim()
    .replace(new RegExp(`^.*${TOKEN_VARIABLE}["']?\\s*[=:]\\s*`), '')
    .replace(/,$/, '')
    .replace(/^(["'])(.*)\1$/, '$2');
  // Another variable was copied: its value is not this token. A token itself can end in `=`.
  if (/^[A-Z][A-Z0-9_]*=[^=]/.test(token)) return null;
  return /^\S{8,}$/.test(token) ? token : null;
}

/** The name of a thread's tab group in Chrome. Unique: the extension resumes a group only when one has the exact title. */
export function tabGroupName(threadId: string): string {
  return `${PRODUCT.title} ${threadId.slice(0, 8)}`;
}

/**
 * What the browser needs on this computer, and the one owner of it: the
 * Playwright helper in `<home>/browser/helper-<version>` and the extension's
 * token. The package does not carry the helper, so only users of the browser
 * download it. Every step can be repeated: it ends in the same state.
 */
export class BrowserSetup {
  /** The helper's folder, and where a thread's downloads go. */
  readonly dir: string;
  private readonly tokenFile: string;

  constructor(home: string) {
    this.dir = path.join(home, 'browser');
    this.tokenFile = path.join(home, BROWSER_TOKEN_FILE);
  }

  private cliIn(folder: string): string {
    return path.join(folder, 'node_modules', BROWSER_HELPER.package, 'cli.js');
  }

  private get helperFolder(): string {
    return path.join(this.dir, `helper-${BROWSER_HELPER.version}`);
  }

  /** The installed helper, else the repo's own when the harness runs from it. */
  private cli(): string | null {
    const installed = this.cliIn(this.helperFolder);
    return existsSync(installed) ? installed : bundledHelperCli();
  }

  /** Read each time: setup runs in another process than the server. */
  private connection(): Connection | null {
    try {
      const saved = JSON.parse(
        readFileSync(this.tokenFile, 'utf8'),
      ) as Partial<Connection> | null;
      return typeof saved?.token === 'string' &&
        saved.token &&
        isBrowserProfile(saved.profile)
        ? { token: saved.token, profile: saved.profile }
        : null;
    } catch {
      return null;
    }
  }

  token(): string | null {
    return this.connection()?.token ?? null;
  }

  /** Both parts are there. Whether Chrome answers is known only at the first call. */
  ready(): boolean {
    return this.token() !== null && this.cli() !== null;
  }

  async status(): Promise<BrowserStatus> {
    const token = this.token() !== null;
    if (this.cli()) return { helper: 'ready', token };
    const other = (await this.entries()).some((name) =>
      name.startsWith('helper-'),
    );
    return { helper: other ? 'other_version' : 'missing', token };
  }

  /** How to start the helper for one thread. */
  async launch(thread: {
    sessionName: string;
    outputDir: string;
  }): Promise<LaunchAnswer> {
    const connection = this.connection();
    if (!connection) return { failure: 'not_set_up', text: '' };
    return this.launchWith(connection, [
      '--output-dir',
      thread.outputDir,
      '--session-name',
      thread.sessionName,
      // Back to the thread's own tabs after a pause or a restart.
      '--resume-session',
    ]);
  }

  private async launchWith(
    { token, profile }: Connection,
    args: string[],
  ): Promise<LaunchAnswer> {
    const cli = this.cli();
    if (!cli) return { failure: 'not_set_up', text: '' };
    await mkdir(this.dir, { recursive: true });
    return {
      cli,
      args: [
        '--extension',
        '--browser',
        profile.browser,
        // Without it the helper looks in `Default`, which is often not the profile in use.
        '--profile-dir-name',
        profile.directory,
        '--background',
        // The session takes its own snapshots. The helper would write each page to a file.
        '--snapshot-mode',
        'none',
        // A site must not offer tools of its own to the agent.
        '--no-webmcp',
        // The highlight tools are not core tools of the helper.
        '--caps=devtools',
        ...args,
      ],
      env: { [TOKEN_VARIABLE]: token },
      // Not a thread's folder: Windows cannot delete the folder a program runs in.
      cwd: this.dir,
      connectMs: BROWSER_LIMITS.connectMs,
    };
  }

  /** Downloads the helper with npm. Nothing is left half done: the folder gets its name when it is complete. */
  async install(): Promise<void> {
    const target = this.helperFolder;
    if (!existsSync(this.cliIn(target))) {
      await mkdir(this.dir, { recursive: true });
      const temporary = await mkdtemp(path.join(this.dir, 'tmp-'));
      try {
        // Its own package: without it npm installs into a package above this folder.
        await writeFile(
          path.join(temporary, 'package.json'),
          '{ "private": true }\n',
        );
        await npmInstall(temporary);
        if (!existsSync(this.cliIn(temporary))) {
          throw new Error(
            'npm finished, but the browser helper is not there. Try again.',
          );
        }
        await rm(target, { recursive: true, force: true });
        await rename(temporary, target);
      } catch (error) {
        await rm(temporary, { recursive: true, force: true }).catch(
          () => undefined,
        );
        throw error;
      }
    }
    await this.removeHelpers(path.basename(target));
  }

  /** Connects to this browser profile once with its token, and saves both only when that works. */
  async connect(connection: Connection): Promise<void> {
    const session = createBrowserSession({
      // The test leaves no tab behind.
      launch: () => this.launchWith(connection, ['--close-tabs-on-disconnect']),
      sites: new Set(),
      isOwnPage: () => false,
    });
    try {
      const seen = await session.port.look(new AbortController().signal);
      if (seen.failure !== null) {
        throw new ServiceError(
          'invalid',
          seen.text || 'Chrome did not answer.',
        );
      }
    } finally {
      await session.close();
    }
    await mkdir(path.dirname(this.tokenFile), { recursive: true });
    await writeFileAtomic(
      this.tokenFile,
      `${JSON.stringify(connection, null, 2)}\n`,
      0o600,
    );
  }

  /** Forgets the token and deletes the helper. Downloads stay. `inUse`: a running server still holds the helper. */
  async remove(): Promise<{ inUse: boolean }> {
    await rm(this.tokenFile, { force: true });
    await this.removeHelpers(null);
    return {
      inUse: (await this.entries()).some((name) => name.startsWith('helper-')),
    };
  }

  private async entries(): Promise<string[]> {
    return readdir(this.dir).catch(() => []);
  }

  /** Delete every helper but `keep`, and what a setup that died left. */
  private async removeHelpers(keep: string | null): Promise<void> {
    for (const name of await this.entries()) {
      const folder = path.join(this.dir, name);
      const old = name.startsWith('helper-') && name !== keep;
      if (!old && !(name.startsWith('tmp-') && (await isStale(folder)))) {
        continue;
      }
      // In use by a running server: the next setup or removal takes it.
      await rm(folder, { recursive: true, force: true }).catch(() => undefined);
    }
  }
}

async function isStale(folder: string): Promise<boolean> {
  const info = await stat(folder).catch(() => null);
  return info !== null && Date.now() - info.mtimeMs > STALE_INSTALL_MS;
}

/** npm in this folder. No path is an argument, so a space in the user's name cannot break the Windows shell. */
function npmInstall(cwd: string): Promise<void> {
  const env: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(process.env)) {
    // Settings of an npm or nx script that started this process, such as a prefix.
    if (!/^(?:npm|nx)_/i.test(name)) env[name] = value;
  }
  // It uses the user's own browser; none is downloaded.
  env.PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD = '1';
  return new Promise((resolve, reject) => {
    const child = spawn(
      'npm',
      [
        'install',
        '--ignore-scripts',
        '--no-audit',
        '--no-fund',
        `${BROWSER_HELPER.package}@${BROWSER_HELPER.version}`,
      ],
      {
        cwd,
        env,
        // npm is a .cmd file on Windows, which only the shell can start.
        shell: process.platform === 'win32',
        stdio: ['ignore', 'ignore', 'pipe'],
      },
    );
    let errors = '';
    child.stderr?.setEncoding('utf8');
    child.stderr?.on('data', (chunk: string) => {
      errors = `${errors}${chunk}`.slice(-1_000);
    });
    child.on('error', () =>
      reject(
        new Error('npm was not found. Install Node.js with npm, then try again.'),
      ),
    );
    child.on('close', (code) => {
      if (code === 0) resolve();
      else {
        reject(
          new Error(
            `npm could not install the browser helper.\n${errors.trim()}`,
          ),
        );
      }
    });
  });
}
