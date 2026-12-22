/** A thread's runs, one after another: start one, and the message queued meanwhile once it settles. */

import { randomUUID } from 'node:crypto';

import type {
  QueuedMessage,
  QueuedRunRequest,
  RunPosture,
  StartRunRequest,
} from '@agent/agent-models';

import type { AgentService } from '../service';
import { startRun } from './start-run';
import type { StartRunResult } from './start-run-types';

const starting = new Set<string>();

/** Start a run on the thread; when it settles, the thread's queued message follows. */
export async function startThreadRun(
  service: AgentService,
  request: StartRunRequest,
): Promise<StartRunResult> {
  const result = await startRun(service, request);
  if (result.ok) {
    void service.runs
      .wait(result.runId)
      .then(() => startQueued(service, request.threadId));
  }
  return result;
}

export function isQueueStarting(threadId: string): boolean {
  return starting.has(threadId);
}

/**
 * Start the thread's queued message, if it has one and nothing runs. A
 * refusal keeps it queued with the reason; there is no retry loop, and a
 * restart never calls this (a queued cloud run is not started unseen).
 */
export async function startQueued(
  service: AgentService,
  threadId: string,
): Promise<void> {
  if (starting.has(threadId) || service.closing()) return;
  starting.add(threadId);
  try {
    const store = await service.threads();
    const queued = await store.readQueued(threadId);
    if (!queued || service.runs.activeRun(threadId)) return;
    const result = await startThreadRun(service, {
      threadId,
      ...queued.request,
    });
    if (!result.ok && result.reason === 'busy') return;
    if ((await store.readQueued(threadId))?.id !== queued.id) return;
    await store.writeQueued(
      threadId,
      result.ok ? null : { ...queued, refused: result.error },
    );
  } catch (error) {
    console.error(
      'starting the queued message failed:',
      error instanceof Error ? error.message : error,
    );
  } finally {
    starting.delete(threadId);
  }
}

export type QueueResult =
  | { ok: true; queued: QueuedMessage }
  | { ok: false; reason: 'not_found' | 'invalid'; error: string };

/** Queue a message (replacing one already queued); starts it at once when nothing runs. */
export async function queueMessage(
  service: AgentService,
  threadId: string,
  request: QueuedRunRequest,
): Promise<QueueResult> {
  const store = await service.threads();
  const thread = store.getThread(threadId);
  if (!thread)
    return { ok: false, reason: 'not_found', error: 'Thread not found' };
  if (thread.parentThreadId)
    return {
      ok: false,
      reason: 'invalid',
      error: 'Sub-agent threads are read-only',
    };
  const queued: QueuedMessage = {
    id: randomUUID(),
    request,
    queuedAt: new Date().toISOString(),
  };
  await store.writeQueued(threadId, queued);
  if (!service.runs.activeRun(threadId)) void startQueued(service, threadId);
  return { ok: true, queued };
}

/** Take the queued message back (into the composer). Null when nothing was queued or the thread is unknown. */
export async function takeQueued(
  service: AgentService,
  threadId: string,
): Promise<QueuedMessage | null> {
  const store = await service.threads();
  if (!store.getThread(threadId)) return null;
  const queued = await store.readQueued(threadId);
  if (queued) await store.writeQueued(threadId, null);
  return queued;
}

/**
 * Send the queued message now: stop the run going (the queue starts once it
 * settles) or, with nothing running, start it. `posture` is the chip as it
 * is now, which wins over the one frozen at enqueue. False when nothing is queued.
 */
export async function sendQueuedNow(
  service: AgentService,
  threadId: string,
  posture: RunPosture | undefined,
): Promise<boolean> {
  const store = await service.threads();
  const queued = await store.readQueued(threadId);
  if (!queued) return false;
  await store.writeQueued(threadId, {
    id: queued.id,
    queuedAt: queued.queuedAt,
    request: { ...queued.request, ...(posture ? { posture } : {}) },
  });
  const active = service.runs.activeRun(threadId);
  if (active) service.runs.cancel(active.runId);
  else await startQueued(service, threadId);
  return true;
}
