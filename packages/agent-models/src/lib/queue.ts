/**
 * Per-thread queued send persisted by the host until the active run settles.
 */

import { parseRunOptions, type StartRunRequest } from './run.js';

export type QueuedRunRequest = Omit<StartRunRequest, 'threadId' | 'rewindThroughSeq' | 'restoreFiles'> & {
  message: NonNullable<StartRunRequest['message']>;
};

export type QueuedMessage = {
  id: string;
  request: QueuedRunRequest;
  queuedAt: string;
  refused?: string;
};

export function parseQueuedRunRequest(raw: unknown): QueuedRunRequest | string {
  if (!raw || typeof raw !== 'object') return 'request body must be an object';
  const run = parseRunOptions(raw as Record<string, unknown>);
  if (typeof run === 'string') return run;
  if (run.rewindThroughSeq !== undefined || run.restoreFiles) return 'a queued message cannot rewind or restore files';
  if (!run.message) return 'a queued message needs a message';
  return { ...run, message: run.message };
}

export function parseQueuedMessage(raw: unknown): QueuedMessage | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  if (typeof value.id !== 'string' || typeof value.queuedAt !== 'string') return null;
  const request = parseQueuedRunRequest(value.request);
  if (typeof request === 'string') return null;
  return {
    id: value.id,
    request,
    queuedAt: value.queuedAt,
    ...(typeof value.refused === 'string' ? { refused: value.refused } : {}),
  };
}