import type { Snapshot } from '@agent/agent-models';
import { runWithSkillRoots } from '@agent/agent-core';

import type { AgentService } from '../service';
import { compactThread } from './compaction';
import {
  prepareRun,
  type MemoryUpdatedPayload,
  type PlanUpdatedPayload,
  type PrepareRunResult,
} from './run-context';
import type { HydratedRun } from './start-run-types';

type AssembledRun = {
  prepared: PrepareRunResult;
  preRunSnapshot: Snapshot | null;
};

/**
 * Build the prompt and tools. If the start is already over the compaction
 * mark, snapshot first and assemble again so the first model call is small.
 */
export async function assembleForLoop(
  service: AgentService,
  run: HydratedRun,
): Promise<AssembledRun> {
  const prepareInput = {
    threadId: run.threadId,
    thread: run.thread,
    webSearch: run.webSearch,
    browser: run.browser,
    posture: run.posture,
    lastUserSeq: run.store.lastUserSeq(run.envelopes) ?? 0,
    envelopes: run.envelopes,
    model: run.useModel,
    endpoint: run.endpoint,
    onMemoryUpdated: (payload: MemoryUpdatedPayload) =>
      service.runs.publish(run.runId, {
        type: 'memory.updated',
        runId: run.runId,
        ...payload,
      }),
    onPlanUpdated: (payload: PlanUpdatedPayload) =>
      service.runs.publish(run.runId, {
        type: 'plan.updated',
        runId: run.runId,
        threadId: run.threadId,
        plan: payload.plan,
      }),
  };
  let prepared = await runWithSkillRoots(run.skillRoots, () =>
    prepareRun(service, prepareInput),
  );
  // Oversized start (window switched down, long last run):
  // compact before the first model call instead of carrying it all run.
  const preRunSnapshot = await compactThread({
    store: run.store,
    threadId: run.threadId,
    model: run.useModel,
    endpoint: run.endpoint,
    flags: prepared.flags,
    envelopes: run.envelopes,
    report: prepared.report,
    modelSettings: run.modelSettings,
    ...(run.compactRoot ? { workspaceRoot: run.compactRoot } : {}),
  });
  if (preRunSnapshot)
    prepared = await runWithSkillRoots(run.skillRoots, () =>
      prepareRun(service, prepareInput),
    );
  return { prepared, preRunSnapshot };
}
