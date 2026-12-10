import { lastRunFrom, type StartRunRequest } from '@agent/agent-models';
import type { RunClaim } from '@agent/agent-core';

import type { AgentService } from '../service';
import { createBrowserSession } from '../browser/browser-session';
import { checkpointBefore } from '../threads/checkpoints';
import { admitAndHydrate } from './admit-and-hydrate';
import { afterRun, createTaskRecordSaver } from './after-run';
import { assembleForLoop } from './assemble-for-loop';
import { buildLoopConfig } from './build-loop-config';
import { emitCompacted } from './compaction';
import { startQueued } from './queue';
import { reject, type StartRunResult } from './start-run-types';
import { titleNewThread } from './thread-title';

/**
 * Append the optional user turn to the thread's ledger and start a run on it:
 * admission, context (compacting an oversized start first), model and
 * thinking options, then everything that happens after the run finishes.
 * `request` is already parsed (parseStartRunRequest). Returns once the run is
 * started.
 */
export async function startThreadRun(
  service: AgentService,
  request: StartRunRequest,
): Promise<StartRunResult> {
  if (service.closing())
    return reject(
      'closing',
      'The agent is shutting down; send again once it is back.',
    );
  // Claim before the first await, so two sends cannot both start a run.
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
  // Writes are chained so an older snapshot never lands after a newer one
  // (each write replaces this run's record in the file).
  const { save: saveTaskRecord, records } = createTaskRecordSaver(
    store,
    threadId,
    runId,
  );
  // Saved as it grows, so a run that dies keeps its findings.
  loop.startOptions.onTaskRecord = saveTaskRecord;

  // Replaced in onFinished; survives only if the server stops mid-run.
  await store.writeLastRun(
    threadId,
    lastRunFrom({ runId, outcome: 'interrupted', iterations: 0, toolCalls: 0 }),
  );

  // Last step before the run: nothing below can refuse it, and no tool runs
  // before this snapshot exists. A failed snapshot is logged and the run goes
  // on without undo (the Changes view then says no snapshot exists).
  const agentHome = service.home();
  if (run.checkpointRoot)
    await checkpointBefore({ agentHome, root: run.checkpointRoot, runId });

  // Spawn approvals: the workspace's allowlist is read once before the run
  // (a missing file is the first-run norm); the rules stay live for the whole
  // run, so a rule granted at a prompt governs the next spawn in it.
  if (run.thread.workspaceRoot)
    await service.approvals().load(run.thread.workspaceRoot);

  // First turn's title: titleNewThread writes the seed synchronously and
  // resolves once the model's replacement is on disk (or failed → seed
  // stands). onFinished waits for that, bounded, so run.settled — the
  // client's last thread-list refresh — usually carries the final title.
  const titleLanded: { current?: Promise<void> } = {};

  // One session per run: idle until the first browser_* call; closed when the run ends.
  const browser = run.browser === true ? createBrowserSession() : undefined;
  if (browser) loop.startOptions.browser = browser;

  try {
    claim.start(loop.startOptions, {
      onFinished: async (result, outcome) => {
        await browser?.close();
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
    await browser?.close();
    throw error;
  }

  service.runs.publish(runId, {
    type: 'plan.updated',
    runId,
    threadId,
    plan: await store.readPlan(threadId),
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
      run.message.content || 'Image chat',
      run.useModel,
      run.endpoint,
    );
  }

  // Once the run has settled (any outcome), a queued message starts. After
  // settle, not inside onFinished: a new claim waits for this run's end.
  void service.runs.wait(runId).then(() => startQueued(service, threadId));

  return { ok: true, runId, ...(run.restore ? { restore: run.restore } : {}) };
}
