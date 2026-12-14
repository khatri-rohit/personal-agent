/**
 * Context window, assembleContext budgets, compaction marks, and thread snapshots.
 * Defaults apply until the host supplies a real model window.
 */

export type ContextBudget = {
  windowTokens: number;
  outputReserveTokens: number;
  toolResultMaxTokens: number;
  keepToolResultsForTurns: number;
  keepAttachmentsForTurns: number;
  carryOverToolTokens: number;
  inRunKeepToolResults: number;
  recordCardTokens: number;
};

export type ContextWindowMode = 'default' | 'model';

export type ContextWindowSource = 'default' | 'model' | 'fallback' | 'served';

export const DEFAULT_CONTEXT_WINDOW_TOKENS = 260_000;

/** Host refuses sends below this; system + tools + one read need room. */
export const MIN_CONTEXT_WINDOW_TOKENS = 32_000;

export const DEFAULT_CONTEXT_BUDGET: ContextBudget = {
  windowTokens: DEFAULT_CONTEXT_WINDOW_TOKENS,
  outputReserveTokens: 20_000,
  toolResultMaxTokens: 4_000,
  keepToolResultsForTurns: 2,
  keepAttachmentsForTurns: 2,
  carryOverToolTokens: 40_000,
  inRunKeepToolResults: 4,
  recordCardTokens: 6_000,
};

export function parseContextWindowMode(value: unknown): ContextWindowMode | undefined {
  return value === 'default' || value === 'model' ? value : undefined;
}

/** Resolve budget window from mode, provider max, and optional served clamp. */
export function resolveContextWindow(input: {
  mode?: ContextWindowMode;
  modelMax: number | null;
  servedMax?: number | null;
}): { windowTokens: number; source: ContextWindowSource } {
  const chosen = chooseContextWindow(input.mode, input.modelMax);
  const served = input.servedMax ?? 0;
  return served > 0 && served < chosen.windowTokens
    ? { windowTokens: served, source: 'served' }
    : chosen;
}

function chooseContextWindow(
  mode: ContextWindowMode | undefined,
  modelMax: number | null,
): { windowTokens: number; source: ContextWindowSource } {
  if (!modelMax || modelMax <= 0) {
    return { windowTokens: DEFAULT_CONTEXT_WINDOW_TOKENS, source: 'fallback' };
  }
  if (mode === 'model') {
    return { windowTokens: modelMax, source: 'model' };
  }
  return {
    windowTokens: Math.min(DEFAULT_CONTEXT_WINDOW_TOKENS, modelMax),
    source: 'default',
  };
}

/** Scale absolute budget knobs to a resolved window. */
export function contextBudgetForWindow(
  windowTokens: number,
  base: ContextBudget = DEFAULT_CONTEXT_BUDGET,
): ContextBudget {
  const input = Math.max(1, windowTokens - base.outputReserveTokens);
  return {
    ...base,
    windowTokens,
    carryOverToolTokens: Math.min(base.carryOverToolTokens, Math.floor(input * 0.2)),
    recordCardTokens: Math.min(base.recordCardTokens, Math.floor(input * 0.05)),
  };
}

export function inputBudgetTokens(budget: Pick<ContextBudget, 'windowTokens' | 'outputReserveTokens'>): number {
  return Math.max(1, budget.windowTokens - budget.outputReserveTokens);
}

const WINDOW_GUARD_SHARE = 0.9;

/** Window guard (flags.windowGuard): one turn cannot fill the input budget alone. */
export function windowGuardTokens(budget: ContextBudget): number {
  return inputBudgetTokens(budget) * WINDOW_GUARD_SHARE;
}

/** Headroom before mid-run hard cap; from measured run growth (re-measure when residency changes). */
export const RUN_ROOM_TOKENS = 90_000;

/**
 * Between-run compaction trigger/target: hard cap minus run room, target half of trigger.
 */
export function compactionMarks(
  budget: Pick<ContextBudget, 'windowTokens' | 'outputReserveTokens'>,
): { at: number; to: number } {
  const cap = hardCapTokens(budget);
  const at = cap - Math.min(RUN_ROOM_TOKENS, cap / 2);
  return { at, to: at / 2 };
}

export const RESTORE_FILES_MAX = 5;
const RESTORE_FILES_MAX_TOKENS = 20_000;
const RESTORE_FILES_SHARE = 0.15;

/** Token ceiling for putting back files edited in compacted turns (Workspace). */
export function restoreFilesTokens(budget: Pick<ContextBudget, 'windowTokens' | 'outputReserveTokens'>): number {
  return Math.min(RESTORE_FILES_MAX_TOKENS, compactionMarks(budget).to * RESTORE_FILES_SHARE);
}

const HARD_CAP_SHARE = 0.9;

/** Mid-run forced compaction threshold (min of 90% window and input budget). */
export function hardCapTokens(budget: Pick<ContextBudget, 'windowTokens' | 'outputReserveTokens'>): number {
  return Math.min(budget.windowTokens * HARD_CAP_SHARE, inputBudgetTokens(budget));
}

export type ContextReportLayer = {
  id: string;
  label: string;
  tokens: number;
};

export type ContextReport = {
  budget: ContextBudget;
  layers: ContextReportLayer[];
  occupiedTokens: number;
  stubbedToolResults: number;
  needsCompaction: boolean;
  windowSource?: ContextWindowSource;
};

export type Snapshot = {
  threadId: string;
  throughSeq: number;
  model: string;
  promptVersion?: string;
  brief: string;
  summary: string;
  transcriptSha?: string;
  files?: SnapshotFile[];
  createdAt: string;
};

export type SnapshotFile = { path: string; content: string; clipped?: boolean };

function parseSnapshotFiles(raw: unknown): SnapshotFile[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((entry) => {
    if (!entry || typeof entry !== 'object') return [];
    const file = entry as Record<string, unknown>;
    if (typeof file.path !== 'string' || typeof file.content !== 'string') return [];
    return [{ path: file.path, content: file.content, ...(file.clipped === true ? { clipped: true } : {}) }];
  });
}

export function parseSnapshot(raw: unknown): Snapshot | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.threadId !== 'string') return null;
  if (typeof r.throughSeq !== 'number' || !Number.isInteger(r.throughSeq) || r.throughSeq < 0) {
    return null;
  }
  if (typeof r.model !== 'string') return null;
  if (typeof r.brief !== 'string') return null;
  if (typeof r.summary !== 'string') return null;
  if (typeof r.createdAt !== 'string') return null;
  const files = parseSnapshotFiles(r.files);
  return {
    threadId: r.threadId,
    throughSeq: r.throughSeq,
    model: r.model,
    brief: r.brief,
    summary: r.summary,
    createdAt: r.createdAt,
    ...(typeof r.promptVersion === 'string' ? { promptVersion: r.promptVersion } : {}),
    ...(typeof r.transcriptSha === 'string' && /^[a-f0-9]{64}$/.test(r.transcriptSha)
      ? { transcriptSha: r.transcriptSha }
      : {}),
    ...(files.length > 0 ? { files } : {}),
  };
}
