import {
  CHECKPOINT_NOT_COVERED,
  normalizeThreadKind,
  workspaceNameFromRoot,
  type RunChanges,
  type SessionTrail,
} from '@agent/agent-models';
import type { AgentService } from '../service';
import { readGitState } from '../threads/git-state';
import { readPullRequest } from '../threads/pull-request';

/**
 * The session trail: folder identity, plain git, an optional `gh` PR.
 * Line totals on `diff` are the working tree vs HEAD plus the open PR's
 * additions/deletions — not this thread's checkpoint files.
 */

const EMPTY_CHANGES: RunChanges = {
  available: false,
  files: [],
  notCovered: CHECKPOINT_NOT_COVERED,
};

export async function buildSessionTrail(
  service: AgentService,
  threadId: string,
): Promise<SessionTrail | null> {
  const store = await service.threads();
  const thread = store.getThread(threadId);
  if (!thread) return null;

  let git = null;
  let pullRequest = null;
  const root = thread.workspaceRoot;
  if (root) {
    const gitState = await readGitState(root);
    git = gitState;
    pullRequest = gitState?.remote ? await readPullRequest(root) : null;
  }

  const added = (git?.added ?? 0) + (pullRequest?.added ?? 0);
  const removed = (git?.removed ?? 0) + (pullRequest?.removed ?? 0);

  return {
    threadId,
    kind: normalizeThreadKind(thread.kind),
    workspace: root ? { name: workspaceNameFromRoot(root), root } : null,
    git,
    pullRequest,
    changes: EMPTY_CHANGES,
    diff:
      git && (added > 0 || removed > 0)
        ? { added, removed, files: git.dirty }
        : null,
  };
}
