/**
 * The per-thread files under `<home>/sessions/<threadId>`: paths only, no I/O.
 */

import path from 'node:path';

export function threadDir(home: string, threadId: string): string {
  return path.join(home, 'sessions', threadId);
}

export function ledgerPath(home: string, threadId: string): string {
  return path.join(threadDir(home, threadId), 'ledger.jsonl');
}

export function snapshotPath(home: string, threadId: string): string {
  return path.join(threadDir(home, threadId), 'snapshot.json');
}

export function planPath(home: string, threadId: string): string {
  return path.join(threadDir(home, threadId), 'plan.json');
}

export function planLogPath(home: string, threadId: string): string {
  return path.join(threadDir(home, threadId), 'plan-log.json');
}

export function lastRunPath(home: string, threadId: string): string {
  return path.join(threadDir(home, threadId), 'last-run.json');
}

export function queuedPath(home: string, threadId: string): string {
  return path.join(threadDir(home, threadId), 'queued.json');
}

export function taskRecordsPath(home: string, threadId: string): string {
  return path.join(threadDir(home, threadId), 'task-records.json');
}

export function traceDir(home: string, threadId: string): string {
  return path.join(threadDir(home, threadId), 'traces');
}

export function blobsDir(home: string, threadId: string): string {
  return path.join(threadDir(home, threadId), 'blobs');
}

export function artifactsDir(home: string, threadId: string): string {
  return path.join(threadDir(home, threadId), 'artifacts');
}
