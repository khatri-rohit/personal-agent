/**
 * Remembers workspace folders the user picked or broad roots from config.
 */

import path from 'node:path';

import { sameWorkspaceRoot } from '@agent/agent-models';

import { writeJsonAtomic } from '../platform/atomic-write';
import { readTextIfExists } from '../platform/read-text';

/**
 * Folders a browser request may open as a workspace. A page must not
 * be able to point the agent at any folder on disk, so a folder is allowed
 * only when a person chose it:
 * - picked in the folder dialog (`/workspace/pick` records it here), or the
 *   one they ran the command in (`/workspace/open`);
 * - already used by a thread (it was chosen before this rule existed);
 * - under AGENT_WORKSPACE_ROOTS (path list), for folders set up by hand.
 * Token clients (eval runner, CLI tools) are not checked: they already
 * have the local access this rule protects.
 */

const WORKSPACES_FILE = 'workspaces.json';

type StoredWorkspaces = { roots: string[] };

function filePath(agentHome: string): string {
  return path.join(agentHome, WORKSPACES_FILE);
}

export async function chosenWorkspaces(agentHome: string): Promise<string[]> {
  const text = await readTextIfExists(filePath(agentHome));
  if (text === null) return [];
  try {
    const parsed = JSON.parse(text) as Partial<StoredWorkspaces>;
    return Array.isArray(parsed.roots) ? parsed.roots.filter((root): root is string => typeof root === 'string') : [];
  } catch {
    return [];
  }
}

export async function rememberWorkspace(agentHome: string, root: string): Promise<void> {
  const roots = await chosenWorkspaces(agentHome);
  if (roots.some((known) => sameWorkspaceRoot(known, root))) return;
  roots.push(root);
  await writeJsonAtomic(filePath(agentHome), { roots } satisfies StoredWorkspaces);
}

function isWithin(root: string, parent: string): boolean {
  const norm = (value: string) => {
    const resolved = path.resolve(value);
    return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
  };
  const relative = path.relative(norm(parent), norm(root));
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

export async function isAllowedWorkspace(input: {
  agentHome: string;
  root: string;
  threadRoots: Array<string | undefined>;
  workspaceRoots: readonly string[];
}): Promise<boolean> {
  const { root } = input;
  if (input.threadRoots.some((known) => known !== undefined && sameWorkspaceRoot(known, root))) return true;
  for (const parent of input.workspaceRoots) {
    if (isWithin(root, parent)) return true;
  }
  return (await chosenWorkspaces(input.agentHome)).some((known) => sameWorkspaceRoot(known, root));
}

export const WORKSPACE_NOT_PICKED =
  'This folder was not chosen in the folder picker. Pick it with "Open folder" first (or add it to AGENT_WORKSPACE_ROOTS).';
