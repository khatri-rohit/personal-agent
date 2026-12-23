import { createHash } from 'node:crypto';

import { workspaceRootKey } from '@agent/agent-models';

/** File-name key for a workspace folder: 24 hex chars of the normalized root's SHA-256. */
export function workspaceFileKey(workspaceRoot: string): string {
  return createHash('sha256').update(workspaceRootKey(workspaceRoot)).digest('hex').slice(0, 24);
}
