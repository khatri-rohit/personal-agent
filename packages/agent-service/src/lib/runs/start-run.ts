/** Append the user turn and start one run on a thread. Callers outside go through `startThreadRun` (queue.ts). */

import { lastRunFrom, uploads, type StartRunRequest } from '@agent/agent-models';
import type { RunClaim } from '@agent/agent-core';

import type { AgentService } from '../service';
import { checkpointBefore } from '../threads/checkpoints';
import { admitAndHydrate } from './admit-and-hydrate';
import { afterRun, createTaskRecordSaver } from './after-run';
import { assembleForLoop } from './assemble-for-loop';
import { buildLoopConfig } from './build-loop-config';
import { emitCompacted } from './compaction';
import { reject, type StartRunResult } from './start-run-types';
import { titleNewThread } from './thread-title';

/**
 * Append the optional user turn to the thread's ledger and start a run on it:
 * admission, context (compacting an oversized start first), model and
 * thinking options, then everything that happens after the run finishes.
 * `request` is already parsed (parseStartRunRequest). Returns once the run is
 * started.
 */
export async function startRun(
  service: AgentService,
  request: StartRunRequest,
): Promise<StartRunResult> {
  if (service.closing())
    return reject(
      'closing',
      'The agent is shutting down; send again once it is back.',
    );
  const claimed = service.runs.claim(request.threadId);
  if (!claimed.ok) {
    return reject(
      'busy',
      'A run is already active for this thread',
      claimed.activeRunId,
    );
  }
  const { claim } = claimed;
  try {
    const result = await startClaimedRun(service, request, claim);
    if (!result.ok) claim.release();
    return result;
  } catch (error) {
    claim.release();
    throw error;
  }
}

async function startClaimedRun(
  service: AgentService,
  request: StartRunRequest,
  claim: RunClaim,
): Promise<StartRunResult> {
  const run = await admitAndHydrate(service, request, claim);
  if (!run.ok) return run;

  const assembled = await assembleForLoop(service, run);
  const loop = await buildLoopConfig(service, run, assembled.prepared);

  const { store, threadId, runId } = run;
  const { save: saveTaskRecord, records } = createTaskRecordSaver(
    store,
    threadId,
    runId,
  );
  loop.startOptions.onTaskRecord = saveTaskRecord;

  await store.writeLastRun(
    threadId,
    lastRunFrom({ runId, outcome: 'interrupted', iterations: 0, toolCalls: 0 }),
  );

  const agentHome = service.home();
  if (run.checkpointRoot)
    await checkpointBefore({ agentHome, root: run.checkpointRoot, runId });

  if (run.thread.workspaceRoot)
    await service.approvals().load(run.thread.workspaceRoot);

  // Read before the start: a read after it would race the loop's own events.
  const plan = await store.readPlan(threadId);

  const titleLanded: { current?: Promise<void> } = {};

  const browser =
    run.browser === true ? service.browsers.borrow(threadId) : undefined;
  if (browser) loop.startOptions.browser = browser.port;

  try {
    claim.start(loop.startOptions, {
      onFinished: async (result, outcome) => {
        browser?.release();
        await afterRun(service, run, {
          agentHome,
          prepared: assembled.prepared,
          system1: loop.system1,
          balanceBefore: loop.balanceBefore,
          titleLanded,
          saveTaskRecord,
          records,
          result,
          outcome,
        });
      },
    });
  } catch (error) {
    browser?.release();
    throw error;
  }

  service.runs.publish(runId, {
    type: 'plan.updated',
    runId,
    threadId,
    plan,
  });
  if (assembled.preRunSnapshot)
    emitCompacted(
      service.runs,
      store,
      runId,
      threadId,
      assembled.preRunSnapshot,
    );

  if (run.isFirstUserTurn && run.message) {
    titleLanded.current = titleNewThread(
      store,
      threadId,
      run.message.content ||
        uploads(run.message.attachments)[0]?.name ||
        'Image chat',
      run.useModel,
      run.provider,
    );
  }

  return { ok: true, runId, ...(run.restore ? { restore: run.restore } : {}) };
}
