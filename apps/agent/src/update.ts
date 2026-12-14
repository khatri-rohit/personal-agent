/**
 * `update`: install the latest published package from npm into the global
 * command. Data in the agent home is untouched.
 */
import { spawnSync } from 'node:child_process';
import os from 'node:os';

import { PRODUCT } from '@agent/agent-models';
import { loadConfig, resolveHome } from '@agent/agent-service';

import type { Install } from './runtime';
import { say } from './say';
import { liveServer } from './server-file';

export type UpdateOptions = {
  home?: string;
  check?: boolean;
};

/** Trim npm stdout to a single version string, or null if empty/garbage. */
export function parseNpmVersion(stdout: string): string | null {
  const version = stdout.trim().split(/\r?\n/, 1)[0]?.trim() ?? '';
  return version.length > 0 ? version : null;
}

/** True when the installed build should be replaced by `latest`. */
export function needsUpdate(
  current: string | null | undefined,
  latest: string,
): boolean {
  return current !== latest;
}

function npmViewLatest(): { version: string | null; error: string | null } {
  const result = spawnSync('npm', ['view', PRODUCT.packageName, 'version'], {
    encoding: 'utf8',
    windowsHide: true,
  });
  if (result.error) {
    return { version: null, error: result.error.message };
  }
  if (result.status !== 0) {
    const detail = (
      result.stderr ||
      result.stdout ||
      `npm exited ${result.status}`
    ).trim();
    return { version: null, error: detail || `npm exited ${result.status}` };
  }
  return { version: parseNpmVersion(result.stdout ?? ''), error: null };
}

function npmInstallLatest(): number {
  const result = spawnSync(
    'npm',
    ['install', '-g', `${PRODUCT.packageName}@latest`],
    {
      stdio: 'inherit',
      windowsHide: true,
    },
  );
  if (result.error) {
    say(`  Could not run npm: ${result.error.message}`);
    return 1;
  }
  return result.status === 0 ? 0 : (result.status ?? 1);
}

/** `update [--check] [--home <dir>]`: refresh the global `pa` from npm. */
export async function updateCommand(
  install: Install,
  options: UpdateOptions = {},
): Promise<number> {
  const current = install.build?.version ?? null;
  say(`  Installed  ${current ?? 'development'}`);

  const { version: latest, error } = npmViewLatest();
  if (error || !latest) {
    say(
      `  Could not read ${PRODUCT.packageName} on npm${error ? `: ${error}` : ''}.`,
    );
    return 1;
  }
  say(`  Latest     ${latest}`);

  if (!needsUpdate(current, latest)) {
    say('  Already up to date.');
    return 0;
  }

  if (options.check) {
    say(
      `  A newer version is available. Run "${PRODUCT.command} update" to install it.`,
    );
    return 0;
  }

  const env = options.home
    ? { ...process.env, AGENT_HOME: options.home }
    : process.env;
  const home = resolveHome(loadConfig(env, os.homedir()));
  const server = await liveServer(home);
  if (server) {
    say(
      `  A server is running on port ${server.port} (pid ${server.pid}). Stop it (Ctrl+C in its terminal), then run "${PRODUCT.command} update" again.`,
    );
    return 1;
  }

  say(`  Installing ${PRODUCT.packageName}@latest…`);
  const code = npmInstallLatest();
  if (code !== 0) return code;

  say(`  Updated. Run "${PRODUCT.command} doctor" to check the install.`);
  say(
    `  If doctor says the browser helper needs an update, run "${PRODUCT.command} browser setup" again.`,
  );
  return 0;
}
