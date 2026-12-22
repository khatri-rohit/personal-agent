/**
 * Post-run housekeeping: checkpoints, compaction, last-run, task records, learning idle.
 */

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

const TITLE_SETTLE_WAIT_MS = 3_000;

type TaskRecordSaver = (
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

type AfterRunFinish = {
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
 * next message is not here: `startThreadRun` waits for settle, then starts it.
 */
export async function afterRun(
  service: AgentService,
  run: HydratedRun,
  finish: AfterRunFinish,
): Promise<void> {
  const { store, threadId, runId } = run;
  const { result, outcome, agentHome, system1 } = finish;

  if (run.checkpointRoot)
    await checkpointAfter({ agentHome, root: run.checkpointRoot, runId });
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
        ...(system1 ? { system1: system1.report() } : {}),
      }),
    );
  } catch (error) {
    console.error(
      'writeLastRun failed:',
      error instanceof Error ? error.message : error,
    );
  }
  finish.saveTaskRecord(result.task);
  await finish.records.writes;
  service.learning.schedule({
    threadId,
    model: run.useModel,
    endpoint: run.endpoint,
    enabled: finish.prepared.flags.learningLoop,
    modelSettings: run.modelSettings,
  });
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
