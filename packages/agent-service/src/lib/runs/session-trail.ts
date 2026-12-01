import {
  CHECKPOINT_NOT_COVERED,
  normalizeThreadKind,
  type RunChanges,
  type SessionTrail,
  type TrailRun,
} from '@agent/agent-models';
import type { AgentService } from '../service';
import { readSettledLastRun } from './run-context';
import { runChanges } from '../threads/checkpoints';
import { readGitState } from '../threads/git-state';

/**
 * The session trail: a projection of what the harness already owns — ledger
 * rows, the durable last-run summary, checkpoint snapshots, plain git — into
 * one read model for the rail. Nothing is stored: a rewind changes the
 * ledger, and the next read of this says so.
 */

/** One run's counts, derived from its ledger rows (oldest first). */
function trailRuns(
  envelopes: { seq: number; ts: string; runId: string | null; record: { role: string } }[],
): TrailRun[] {
  const runs: TrailRun[] = [];
  for (const envelope of envelopes) {
    if (!envelope.runId) continue;
    const existing = runs.find((run) => run.runId === envelope.runId);
    if (!existing) {
      runs.push({
        runId: envelope.runId,
        iterations: 0,
        toolCalls: 0,
        startedAt: envelope.ts,
        finishedAt: envelope.ts,
      });
      continue;
    }
    existing.finishedAt = envelope.ts;
    if (envelope.record.role === 'assistant') existing.iterations += 1;
    if (envelope.record.role === 'tool') existing.toolCalls += 1;
  }
  return runs;
}

/** `GET /threads/:id/session`: everything the rail shows, or null when the thread does not exist. */

/** The rail polls this route; the shadow-repo diffs behind `runChanges` should not pay for that. */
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
  const lastRun = await readSettledLastRun(service, store, threadId);

  let changes: RunChanges = { available: false, files: [], notCovered: CHECKPOINT_NOT_COVERED };
  let git = null;
  if (thread.workspaceRoot) {
    git = await readGitState(thread.workspaceRoot);
    if (runs.length > 0) {
      changes = await readRunChanges(service, threadId, thread.workspaceRoot, runs);
    }
  }

  return {
    threadId,
    kind: normalizeThreadKind(thread.kind),
    git,
    changes,
    runs,
    ...(lastRun ? { lastRun } : {}),
  };
}