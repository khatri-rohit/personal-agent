import { lastRunFrom, type RunOutcome } from '@agent/agent-models';
import {
  type RunLoopResult,
  type System1Port,
  taskRecordFromRun,
} from '@agent/agent-core';

import { appendUsageLog, capacitySnapshot } from '../models/capacity';
import type { AgentService } from '../service';
import { checkpointAfter } from '../threads/checkpoints';
import type { ThreadStore } from '../threads/thread-store';
import { maybeCompactThread } from './compaction';
import type { PrepareRunResult } from './run-context';
import type { HydratedRun } from './start-run-types';

/** First turn's title: onFinished waits this long so run.settled usually carries it. */
const TITLE_SETTLE_WAIT_MS = 3_000;

export type TaskRecordSaver = (
  task: Parameters<typeof taskRecordFromRun>[1],
) => void;

export type RecordWrites = { writes: Promise<void> };

export function createTaskRecordSaver(
  store: ThreadStore,
  threadId: string,
  runId: string,
): { save: TaskRecordSaver; records: RecordWrites } {
  const records: RecordWrites = { writes: Promise.resolve() };
  const save: TaskRecordSaver = (task) => {
    const record = taskRecordFromRun(runId, task);
    if (!record) return;
    records.writes = records.writes
      .then(() => store.appendTaskRecord(threadId, record))
      .catch((error: unknown) => {
        console.error(
          'appendTaskRecord failed:',
          error instanceof Error ? error.message : error,
        );
      });
  };
  return { save, records };
}

export type AfterRunFinish = {
  agentHome: string;
  prepared: PrepareRunResult;
  system1: System1Port | undefined;
  balanceBefore: ReturnType<typeof capacitySnapshot>;
  titleLanded: { current?: Promise<void> };
  saveTaskRecord: TaskRecordSaver;
  records: RecordWrites;
  result: RunLoopResult;
  outcome: RunOutcome;
};

/**
 * onFinished: durable after-effects while SSE is still open. Queueing the
 * next message is not here — startClaimedRun waits for settle, then starts it.
 */
export async function afterRun(
  service: AgentService,
  run: HydratedRun,
  finish: AfterRunFinish,
): Promise<void> {
  const { store, threadId, runId } = run;
  const { result, outcome, agentHome, system1 } = finish;

  // First, so the run's changes are readable once the run has settled,
  // and the folder is free for the next writer (whatever the outcome).
  if (run.checkpointRoot)
    await checkpointAfter({ agentHome, root: run.checkpointRoot, runId });
  // Not awaited: the balance read after a run must not delay compaction.
  void appendUsageLog(run.accountKey, agentHome, {
    runId: result.runId,
    threadId,
    model: run.useModel,
    endpoint: run.endpoint,
    status: result.status,
    ...(result.limitReason ? { limitReason: result.limitReason } : {}),
    usage: result.usage,
    balanceBefore: finish.balanceBefore,
  });
  try {
    await store.writeLastRun(
      threadId,
      lastRunFrom({
        runId,
        outcome,
        iterations: result.iterations,
        toolCalls: result.toolCalls,
        ...(result.limitReason ? { limitReason: result.limitReason } : {}),
        // Keeps the System 1 notice across a reload (the SSE event is live-only).
        ...(system1 ? { system1: system1.report() } : {}),
      }),
    );
  } catch (error) {
    console.error(
      'writeLastRun failed:',
      error instanceof Error ? error.message : error,
    );
  }
  // The run's findings outlive it: later runs of the thread see them in
  // their prompt prefix (a rewind that cuts this run drops them). The
  // final record goes after any save still in flight, so it is the last.
  finish.saveTaskRecord(result.task);
  await finish.records.writes;
  // Restarts the idle timer; the review runs once the thread goes quiet.
  service.learning.schedule({
    threadId,
    model: run.useModel,
    endpoint: run.endpoint,
    enabled: finish.prepared.flags.learningLoop,
    modelSettings: run.modelSettings,
  });
  // The first turn's title, before run.settled goes out: the client's
  // settle-time refresh is the last one that shows it without a new
  // send or navigation. Bounded: a slow title path must not hold the
  // run's end hostage; a late title still writes for the next refresh.
  if (finish.titleLanded.current) {
    let settleTimer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        finish.titleLanded.current,
        new Promise<void>((resolve) => {
          settleTimer = setTimeout(resolve, TITLE_SETTLE_WAIT_MS);
        }),
      ]);
    } finally {
      clearTimeout(settleTimer);
    }
  }
  // A cancelled run leaves compaction to the next run's pre-run pass, so
  // nothing it writes can race that run's rewind.
  if (outcome === 'cancelled' || !result.contextReport) return;
  await maybeCompactThread({
    runs: service.runs,
    store,
    threadId,
    runId,
    model: run.useModel,
    endpoint: run.endpoint,
    flags: finish.prepared.flags,
    report: result.contextReport,
    modelSettings: run.modelSettings,
    ...(run.compactRoot ? { workspaceRoot: run.compactRoot } : {}),
  });
}
