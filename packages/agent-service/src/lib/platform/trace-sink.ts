/**
 * JSONL trace sink for per-run traces under a thread session directory.
 */

import { mkdir, appendFile } from 'node:fs/promises';
import path from 'node:path';

import { TRACE_SCHEMA_VERSION } from '@agent/agent-models';
import type { TraceEvent } from '@agent/agent-core';

import type { ThreadStore } from '../threads/thread-store.js';

const tails = new Map<string, Promise<void>>();
const seqs = new Map<string, number>();
const MAX_TRACKED_RUNS = 2_000;

function nextSeq(file: string): number {
  const seq = (seqs.get(file) ?? 0) + 1;
  seqs.delete(file);
  seqs.set(file, seq);
  if (seqs.size > MAX_TRACKED_RUNS) {
    const oldest = seqs.keys().next().value;
    if (oldest !== undefined) seqs.delete(oldest);
  }
  return seq;
}

/**
 * Append-only JSONL trace sink. One file per run under `<dir>/<runId>.jsonl`.
 * Each line is a TraceEvent stamped with `v` (schema version, so an offline
 * reader can parse old traces), `ts`, and `seq` (per-file emit order, since
 * several events share a millisecond). Writes to one file are chained, so
 * lines land in emit order. Failures are swallowed so a trace write never
 * kills a run.
 */
export function createJsonlTraceSink(dir: string): (event: TraceEvent) => void {
  const ready = mkdir(dir, { recursive: true }).catch(() => undefined);

  return (event) => {
    const file = path.join(dir, `${event.runId}.jsonl`);
    const line = JSON.stringify({
      v: TRACE_SCHEMA_VERSION,
      ts: new Date().toISOString(),
      seq: nextSeq(file),
      ...event,
    });
    const tail = Promise.all([tails.get(file), ready]).then(() =>
      appendFile(file, `${line}\n`).catch(() => undefined),
    );
    tails.set(file, tail);
    void tail.then(() => {
      if (tails.get(file) === tail) tails.delete(file);
    });
  };
}

/** A thread's run traces: `<thread>/traces/<runId>.jsonl`. */
export function threadTraceSink(
  store: Pick<ThreadStore, 'traceDir'>,
  threadId: string,
): (event: TraceEvent) => void {
  return createJsonlTraceSink(store.traceDir(threadId));
}
