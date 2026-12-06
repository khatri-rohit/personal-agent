import { execFile } from 'node:child_process';

import { shortenGitRemote, type GitState } from '@agent/agent-models';

/**
 * Plain git state of a workspace folder, for the session card. Read-only:
 * this never writes, stages or configures anything in the person's
 * repository (unlike the checkpoint shadow repo, which has its own git dir).
 *
 * A folder that is not a repository — or a machine without git — is a normal
 * state, not an error: every failure resolves to null.
 */

const TTL_MS = 2_000;
const cache = new Map<string, { at: number; state: GitState | null }>();

/** Git variables in the API's own environment (GIT_DIR, GIT_INDEX_FILE, …) would redirect the read. */
export function gitEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (!key.toUpperCase().startsWith('GIT_')) env[key] = value;
  }
  env.GIT_TERMINAL_PROMPT = '0';
  return env;
}

function git(root: string, args: string[]): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(
      'git',
      ['-C', root, ...args],
      { windowsHide: true, timeout: 5_000, env: gitEnv() },
      (error, stdout) => resolve(error ? null : stdout),
    );
  });
}

/**
 * A folder that is not a git work tree — or a machine without git — is
 * null. The card then omits remote, branch, and PR.
 */
async function readUncached(root: string): Promise<GitState | null> {
  const inside = await git(root, ['rev-parse', '--is-inside-work-tree']);
  if (inside === null || inside.trim() !== 'true') return null;
  const branch = await git(root, ['rev-parse', '--abbrev-ref', 'HEAD']);
  if (branch === null) return null;
  const [head, status, remote] = await Promise.all([
    git(root, ['rev-parse', '--short', 'HEAD']),
    git(root, ['status', '--porcelain']),
    git(root, ['remote', 'get-url', 'origin']),
  ]);
  return {
    branch: branch.trim() === 'HEAD' ? null : branch.trim(),
    head: head === null ? null : head.trim(),
    dirty: status === null ? 0 : status.split('\n').filter((line) => line.trim()).length,
    remote: remote === null || !remote.trim() ? null : shortenGitRemote(remote),
  };
}

/** Cached for `TTL_MS` per folder: the card polls it, git should not pay for that. */
export async function readGitState(root: string): Promise<GitState | null> {
  const key = process.platform === 'win32' ? root.toLowerCase() : root;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.state;
  const state = await readUncached(root);
  cache.set(key, { at: Date.now(), state });
  return state;
}
