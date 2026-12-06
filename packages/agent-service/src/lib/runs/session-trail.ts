import {
  CHECKPOINT_NOT_COVERED,
  diffOverview,
  normalizeThreadKind,
  workspaceNameFromRoot,
  type RunChanges,
  type SessionTrail,
} from '@agent/agent-models';
import type { AgentService } from '../service';
import { runChanges } from '../threads/checkpoints';
import { readGitState } from '../threads/git-state';
import { readPullRequest } from '../threads/pull-request';

/**
 * The session trail: a projection of what the harness already owns — the
 * thread's folder, checkpoint snapshots, plain git, an optional `gh` PR —
 * into the session card's read model. Nothing is stored: a rewind changes
 * the ledger, and the next read of this says so.
 */

type TrailRun = {
  runId: string;
  startedAt: string;
  finishedAt: string;
};

/** Run ids in ledger order, for the checkpoint diff. Oldest first. */
function trailRuns(
  envelopes: { seq: number; ts: string; runId: string | null }[],
): TrailRun[] {
  const runs: TrailRun[] = [];
  for (const envelope of envelopes) {
    if (!envelope.runId) continue;
    const existing = runs.find((run) => run.runId === envelope.runId);
    if (!existing) {
      runs.push({
        runId: envelope.runId,
        startedAt: envelope.ts,
        finishedAt: envelope.ts,
      });
      continue;
    }
    existing.finishedAt = envelope.ts;
  }
  return runs;
}

/** `GET /threads/:id/session`: everything the card shows, or null when the thread does not exist. */

/** The card polls this route; the shadow-repo diffs behind `runChanges` should not pay for that. */
const CHANGES_TTL_MS = 2_000;
const changesCache = new Map<string, { at: number; changes: RunChanges }>();

async function readRunChanges(service: AgentService, threadId: string, root: string, runs: TrailRun[]): Promise<RunChanges> {
  const runIds = runs.map((run) => run.runId);
  const key = `${threadId}\0${runIds.join(',')}`;
  const hit = changesCache.get(key);
  if (hit && Date.now() - hit.at < CHANGES_TTL_MS) return hit.changes;
  const changes = await runChanges({ agentHome: service.home(), root, runIds });
  changesCache.set(key, { at: Date.now(), changes });
  return changes;
}

export async function buildSessionTrail(
  service: AgentService,
  threadId: string,
): Promise<SessionTrail | null> {
  const store = await service.threads();
  const thread = store.getThread(threadId);
  if (!thread) return null;

  const envelopes = await store.readLedger(threadId, 0);
  const runs = trailRuns(envelopes);

  let changes: RunChanges = { available: false, files: [], notCovered: CHECKPOINT_NOT_COVERED };
  let git = null;
  let pullRequest = null;
  const root = thread.workspaceRoot;
  if (root) {
    const gitState = await readGitState(root);
    const [pr, nextChanges] = await Promise.all([
      gitState?.remote ? readPullRequest(root) : Promise.resolve(null),
      runs.length > 0
        ? readRunChanges(service, threadId, root, runs)
        : Promise.resolve(changes),
    ]);
    git = gitState;
    pullRequest = pr;
    changes = nextChanges;
  }

  return {
    threadId,
    kind: normalizeThreadKind(thread.kind),
    workspace: root
      ? { name: workspaceNameFromRoot(root), root }
      : null,
    git,
    pullRequest,
    changes,
    diff:
      changes.available && changes.files.length > 0
        ? diffOverview(changes.files)
        : null,
  };
}
