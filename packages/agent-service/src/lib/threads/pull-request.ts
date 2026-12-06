import { execFile } from 'node:child_process';

import { parsePullRequestRef, type PullRequestRef } from '@agent/agent-models';

import { gitEnv } from './git-state';

/**
 * Best-effort open PR for the current branch. `gh` is optional: missing,
 * unauthenticated, or a repo with no PR are all null — never an error.
 */

const TTL_MS = 15_000;
const cache = new Map<string, { at: number; pr: PullRequestRef | null }>();

function ghPrView(root: string): Promise<string | null> {
  return new Promise((resolve) => {
    execFile(
      'gh',
      ['pr', 'view', '--json', 'number,url,title'],
      {
        cwd: root,
        windowsHide: true,
        timeout: 5_000,
        env: { ...gitEnv(), GH_PROMPT_DISABLED: '1' },
      },
      (error, stdout) => resolve(error ? null : stdout),
    );
  });
}

async function readUncached(root: string): Promise<PullRequestRef | null> {
  const raw = await ghPrView(root);
  if (!raw) return null;
  try {
    return parsePullRequestRef(JSON.parse(raw) as unknown);
  } catch {
    return null;
  }
}

/** Cached longer than git: `gh` is slower and a PR number barely moves. */
export async function readPullRequest(root: string): Promise<PullRequestRef | null> {
  const key = process.platform === 'win32' ? root.toLowerCase() : root;
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < TTL_MS) return hit.pr;
  const pr = await readUncached(root);
  cache.set(key, { at: Date.now(), pr });
  return pr;
}
