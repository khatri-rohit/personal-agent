/**
 * Harness-owned task phase and snapshot (orient → locate → change → verify → report, etc.).
 */

export type TaskPhase = 'orient' | 'locate' | 'change' | 'record' | 'verify' | 'report' | 'blocked';

export type WorkingSetEntry = {
  path: string;
  reads: number;
  lastRange?: { from: number; to: number; of: number };
  lastReadIteration?: number;
  edits: number;
  failedEdits: number;
  lastEditIteration?: number;
};

export type TaskCommand = {
  command: string;
  exitCode?: number;
  iteration: number;
  afterEdit: boolean;
  check: boolean;
};

export type TaskEvidence = {
  edits: number;
  failedEdits: number;
  commands: TaskCommand[];
  toolErrors: number;
  /** The step of the first edit no check followed; 0 for an earlier run's edit. */
  unverifiedSince: number | null;
  uncheckedFiles: string[];
  lastCheck: TaskCommand | null;
  reviewed: boolean;
  findings: TaskFinding[];
  lastEvidenceIteration: number;
};

/**
 * What the runs before this one left unproven in the workspace: edits with no
 * check after them, or a check after them that failed. Worked out from the
 * ledger, never stored.
 */
export type CarriedCheck =
  | { state: 'unchecked'; files: string[] }
  | { state: 'failed'; check: TaskCommand };

export type TaskClass = 'small' | 'medium' | 'long';

export type TaskShape = 'change' | 'research' | 'answer' | 'unknown';

export type TaskFinding = {
  claim: string;
  evidence: string;
  topic?: string;
  iteration: number;
  verification: 'verified' | 'corrected' | 'unverified' | 'skipped';
  source?: string;
};

export type TaskStateSnapshot = {
  phase: TaskPhase;
  iteration: number;
  taskClass: TaskClass;
  shape: TaskShape;
  workingSet: WorkingSetEntry[];
  evidence: TaskEvidence;
  phaseIterations: Partial<Record<TaskPhase, number>>;
  childGaps: string[];
};

export const TASK_STATE_COMMANDS_MAX = 20;

export type RunTaskRecord = {
  runId: string;
  finishedAt: string;
  findings: TaskFinding[];
  openQuestions: string[];
};

const VERIFICATIONS: ReadonlyArray<TaskFinding['verification']> = ['verified', 'corrected', 'unverified', 'skipped'];

function parseFinding(raw: unknown): TaskFinding | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  if (typeof value.claim !== 'string' || typeof value.evidence !== 'string') return null;
  const verification = VERIFICATIONS.includes(value.verification as TaskFinding['verification'])
    ? (value.verification as TaskFinding['verification'])
    : 'skipped';
  return {
    claim: value.claim,
    evidence: value.evidence,
    ...(typeof value.topic === 'string' ? { topic: value.topic } : {}),
    iteration: typeof value.iteration === 'number' ? value.iteration : 0,
    verification,
    ...(typeof value.source === 'string' ? { source: value.source } : {}),
  };
}

/** Stored run records, oldest first; malformed entries are dropped. */
export function parseRunTaskRecords(raw: unknown): RunTaskRecord[] {
  if (!Array.isArray(raw)) return [];
  const records: RunTaskRecord[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const value = item as Record<string, unknown>;
    if (typeof value.runId !== 'string' || typeof value.finishedAt !== 'string') continue;
    const findings = Array.isArray(value.findings)
      ? value.findings.map(parseFinding).filter((finding): finding is TaskFinding => finding !== null)
      : [];
    const openQuestions = Array.isArray(value.openQuestions)
      ? value.openQuestions.filter((entry): entry is string => typeof entry === 'string')
      : [];
    records.push({ runId: value.runId, finishedAt: value.finishedAt, findings, openQuestions });
  }
  return records;
}
