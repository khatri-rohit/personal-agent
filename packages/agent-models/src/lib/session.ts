/**
 * The session trail: everything a person needs to see where a thread sits,
 * read by GET /threads/:id/session. Host-side projection over what the
 * harness already owns — ledger rows, the last-run summary, checkpoint
 * snapshots, plain `git` on the workspace folder. No new durable store.
 */
import {
  parseRunChanges,
  type RunChanges,
} from './checkpoint.js';
import { parseThreadKind, type ThreadKind } from './thread.js';
import { parseThreadLastRun, type ThreadLastRun } from './thread-last-run.js';

/** Plain git state of the workspace folder, as `git` reports it right now. */
export type GitState = {
  /** Current branch name; null in a detached-HEAD repo (a sha is not a branch). */
  branch: string | null;
  /** Short HEAD sha; null when git cannot answer. */
  head: string | null;
  /** How many paths `status --porcelain` reports as changed or untracked. */
  dirty: number;
};

/**
 * One run the ledger holds, with counts derived from its rows. Status and
 * exact limits come from `lastRun`; rows cannot say how an older run ended.
 */
export type TrailRun = {
  runId: string;
  iterations: number;
  toolCalls: number;
  /** First and last ledger row of that run (row timestamps, not markers). */
  startedAt: string;
  finishedAt: string;
};

/** Durable facts about a thread and its workspace, for the session rail. */
export type SessionTrail = {
  threadId: string;
  kind: ThreadKind;
  /** Folder state; null on home threads and when the folder is not a git repo. */
  git: GitState | null;
  /** Combined file changes of the ledger's runs; `available:false` on home threads. */
  changes: RunChanges;
  /** Runs in ledger order, oldest first. */
  runs: TrailRun[];
  /** The thread's durable last-run summary; absent before the first settle. */
  lastRun?: ThreadLastRun;
};

/** Trust boundary for `GET /threads/:id/session` at every client. */
export function parseSessionTrail(raw: unknown): SessionTrail | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  if (typeof value.threadId !== 'string' || !value.threadId) return null;
  const kind = parseThreadKind(value.kind);
  if (!kind) return null;
  const changes = parseRunChanges(value.changes);
  if (!changes) return null;
  if (!Array.isArray(value.runs)) return null;
  const runs: TrailRun[] = [];
  for (const entry of value.runs) {
    const run = parseTrailRun(entry);
    if (!run) return null;
    runs.push(run);
  }
  const lastRun = parseThreadLastRun(value.lastRun);
  return {
    threadId: value.threadId,
    kind,
    git: parseGitState(value.git),
    changes,
    runs,
    ...(lastRun ? { lastRun } : {}),
  };
}

/** Null when the folder is not a repo (home thread, or git absent). */
export function parseGitState(raw: unknown): GitState | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  if (value.branch !== null && typeof value.branch !== 'string') return null;
  if (value.head !== null && typeof value.head !== 'string') return null;
  if (typeof value.dirty !== 'number' || !Number.isFinite(value.dirty)) return null;
  return {
    branch: value.branch,
    head: value.head,
    dirty: value.dirty,
  };
}

function parseTrailRun(raw: unknown): TrailRun | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  if (typeof value.runId !== 'string' || !value.runId) return null;
  if (typeof value.iterations !== 'number' || !Number.isFinite(value.iterations)) return null;
  if (typeof value.toolCalls !== 'number' || !Number.isFinite(value.toolCalls)) return null;
  if (typeof value.startedAt !== 'string') return null;
  if (typeof value.finishedAt !== 'string') return null;
  return {
    runId: value.runId,
    iterations: value.iterations,
    toolCalls: value.toolCalls,
    startedAt: value.startedAt,
    finishedAt: value.finishedAt,
  };
}

