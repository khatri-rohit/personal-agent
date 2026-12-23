/** The folder one trial works in: a git repository, so what the agent changed can be read back. */
import { existsSync } from 'node:fs';
import { cp, mkdir, rm } from 'node:fs/promises';
import path from 'node:path';

import { exec, git } from './exec';
import type { LoadedTask } from './task';

const NPM_CI_TIMEOUT_MS = 20 * 60_000;

/**
 * A fresh workspace for a trial in `dir` (whatever was there is deleted), or
 * null for a Home chat. A task folder's `workspace/` is copied and
 * committed; a `repo` task is cloned at its commit, with its dependencies.
 */
export async function createWorkspace(
  loaded: LoadedTask,
  dir: string,
): Promise<string | null> {
  await rm(dir, {
    recursive: true,
    force: true,
    maxRetries: 5,
    retryDelay: 200,
  });
  const { repo } = loaded.task;
  if (repo) {
    await cloneAt(repo, dir);
    return dir;
  }
  const files = loaded.dir ? path.join(loaded.dir, 'workspace') : '';
  if (!files || !existsSync(files)) return null;
  await mkdir(path.dirname(dir), { recursive: true });
  await cp(files, dir, { recursive: true });
  const setup = path.join(loaded.dir!, 'setup.mjs');
  if (existsSync(setup))
    await must(exec(process.execPath, [setup], { cwd: dir }));
  await must(git(dir, ['init', '--quiet']));
  await must(git(dir, ['add', '--all']));
  await must(
    git(dir, [
      ...['-c', 'user.name=eval', '-c', 'user.email=eval@localhost'],
      ...['commit', '--quiet', '--no-verify', '-m', 'start'],
    ]),
  );
  return dir;
}

async function cloneAt(
  repo: { source: string; commit: string },
  dir: string,
): Promise<void> {
  const remote = /^[a-z]+:\/\/|^git@/i.test(repo.source);
  const source = remote ? repo.source : path.resolve(repo.source);
  await mkdir(dir, { recursive: true });
  await must(git(dir, ['clone', '--no-checkout', '--quiet', source, '.']));
  await must(git(dir, ['checkout', '--quiet', '--detach', repo.commit]));
  await must(git(dir, ['remote', 'remove', 'origin']));
  if (!existsSync(path.join(dir, 'package-lock.json'))) return;
  await must(
    exec('npm ci --no-audit --no-fund', [], {
      cwd: dir,
      shell: true,
      timeoutMs: NPM_CI_TIMEOUT_MS,
    }),
  );
}

async function must(run: ReturnType<typeof exec>): Promise<void> {
  const { code, out } = await run;
  if (code !== 0)
    throw new Error(
      `The workspace was not set up: ${out.trim().slice(-2_000)}`,
    );
}
