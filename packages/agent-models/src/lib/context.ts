/**
 * Token budget for assembleContext. Numbers are defaults until /api/show
 * supplies a real window.
 */
export type ContextBudget = {
  /** Total model context window. */
  windowTokens: number;
  /** Reserved for the model's answer. */
  outputReserveTokens: number;
  /** Per-call cap before a tool result is stubbed even in the recent tail. */
  toolResultMaxTokens: number;
  /** Tool results older than this many user turns become stubs. */
  keepToolResultsForTurns: number;
  /** Image attachments older than this many user turns become text stubs. */
  keepAttachmentsForTurns: number;
  /**
   * Tool results from earlier turns kept in full when a run starts, newest
   * first. Past it the older ones become cards (the same cards results older
   * than `keepToolResultsForTurns` get). Absolute, like the in-run working
   * set: a "continue" turn used to carry the whole previous run's results
   * (live run: 154k tokens on every call).
   */
  carryOverToolTokens: number;
  /** Newest steps the in-run evictions keep in place. */
  inRunKeepToolResults: number;
  /**
   * Tokens of findings the harness card shows (newest first). The card is
   * sent on every call, so it is part of the window like any other item.
   * A record that does not fit is stored whole as a blob; the card shows
   * the newest findings, a per-topic count for the rest and the sha.
   */
  recordCardTokens: number;
};

/**
 * Which window a thread budgets against. `default` caps at 260k (or the
 * model's size when smaller); `model` uses the model's full reported size.
 */
export type ContextWindowMode = 'default' | 'model';

/**
 * Provenance of ContextReport.budget.windowTokens (host sets after assemble).
 * `served`: a local daemon runs the model with a smaller context than the
 * chosen window, so the window was clamped to what is actually served.
 */
export type ContextWindowSource = 'default' | 'model' | 'fallback' | 'served';

export const DEFAULT_CONTEXT_WINDOW_TOKENS = 260_000;

/**
 * Smallest window a run starts on. Below it the system prompt, tool schemas
 * and one real file read leave too little room for the conversation, so the
 * host refuses the send with a clear message instead of running degraded.
 */
export const MIN_CONTEXT_WINDOW_TOKENS = 32_000;

export const DEFAULT_CONTEXT_BUDGET: ContextBudget = {
  windowTokens: DEFAULT_CONTEXT_WINDOW_TOKENS,
  outputReserveTokens: 20_000,
  /** ~16k chars; cards are small, slices max 8k — keep recent research readable. */
  toolResultMaxTokens: 4_000,
  keepToolResultsForTurns: 2,
  keepAttachmentsForTurns: 2,
  carryOverToolTokens: 40_000,
  inRunKeepToolResults: 4,
  /** ~24k chars: about 200 typical (~120-char) findings. */
  recordCardTokens: 6_000,
};

export function parseContextWindowMode(value: unknown): ContextWindowMode | undefined {
  return value === 'default' || value === 'model' ? value : undefined;
}

/**
 * The window a run budgets against. `modelMax` is the provider-reported
 * context length (null when /api/show failed → 260k fallback). `servedMax`
 * is the context a local daemon actually loaded the model with: the
 * OpenAI-compatible endpoint cannot ask for a size, and a prompt past the
 * served size is cut from the front without an error, so it caps the window.
 */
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

/** Budget for a resolved window. Absolute knobs stay below a share of the input budget. */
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

/** Tokens a request may hold: the window minus the output reserve. */
export function inputBudgetTokens(budget: Pick<ContextBudget, 'windowTokens' | 'outputReserveTokens'>): number {
  return Math.max(1, budget.windowTokens - budget.outputReserveTokens);
}

/**
 * Share of the input budget past which one turn's results stop joining the
 * prompt (flags.windowGuard). Below the send limit, so it only acts where
 * the evictions cannot keep up: one turn that alone fills the window.
 */
const WINDOW_GUARD_SHARE = 0.9;

/** The window guard in tokens (flags.windowGuard). */
export function windowGuardTokens(budget: ContextBudget): number {
  return inputBudgetTokens(budget) * WINDOW_GUARD_SHARE;
}

/**
 * Room one run needs between its start and the hard cap: how much a run
 * grows its prompt. Measured on 283 real runs (2026-12-02): p50 24k, p90
 * 68k, p95 87k tokens. Re-measure with `nx run @agent/agent-eval:metrics` when the
 * residency rules change.
 */
export const RUN_ROOM_TOKENS = 90_000;

/**
 * Between-run compaction marks in tokens, from one rule: leave the next run
 * room. Compact when the prompt is over `at` = hard cap − one run's room;
 * a run that starts under it reaches the mid-run hard cap only when it
 * grows more than a p95 run. The room is at most half the hard cap, so a
 * small window still keeps history. `to` is half of `at`: the thread lands
 * far enough under the trigger that an ordinary next run does not compact
 * again. Both follow the window the thread chose (the incumbent model);
 * the meter draws them from this function. `to` is a ceiling for what
 * stays, not a guaranteed landing size: the summary is also bounded by
 * the summarization call's output headroom.
 *
 * 32k → 6k / 3k · 128k → 54k / 27k · 260k → 144k / 72k · 1M → 810k / 405k.
 */
export function compactionMarks(
  budget: Pick<ContextBudget, 'windowTokens' | 'outputReserveTokens'>,
): { at: number; to: number } {
  const cap = hardCapTokens(budget);
  const at = cap - Math.min(RUN_ROOM_TOKENS, cap / 2);
  return { at, to: at / 2 };
}

/** Most files a compaction puts back (the most recently edited first). */
export const RESTORE_FILES_MAX = 5;
/** Ceiling on what restored files may take, in tokens. */
const RESTORE_FILES_MAX_TOKENS = 20_000;
/** Share of the compaction target restored files may take. */
const RESTORE_FILES_SHARE = 0.15;

/**
 * Tokens a compaction may spend putting back the current contents of the
 * files the compacted turns edited (Workspace threads). Compaction already
 * breaks the cached prefix, so this costs window, not a cache break; it
 * saves the read the agent would otherwise make to edit again. A share of
 * the compaction target, so a small window keeps its room for the run.
 */
export function restoreFilesTokens(budget: Pick<ContextBudget, 'windowTokens' | 'outputReserveTokens'>): number {
  return Math.min(RESTORE_FILES_MAX_TOKENS, compactionMarks(budget).to * RESTORE_FILES_SHARE);
}

/** Share of the window past which a run forces a mid-run compaction at a turn boundary. */
const HARD_CAP_SHARE = 0.9;

/**
 * The mid-run hard cap in tokens: past it, at a turn boundary, the run
 * forces a compaction (a model-call summary) before its next model call.
 * At most the input budget: on a window under ten output reserves, 90% of
 * the window is past what the provider accepts, so the cap is the input
 * budget itself — the forced compaction must fire before the prompt would
 * be rejected, not after.
 */
export function hardCapTokens(budget: Pick<ContextBudget, 'windowTokens' | 'outputReserveTokens'>): number {
  return Math.min(budget.windowTokens * HARD_CAP_SHARE, inputBudgetTokens(budget));
}

/** Per-layer sizes returned with an assembled prompt for the context meter. */
export type ContextReportLayer = {
  id: string;
  label: string;
  tokens: number;
};

export type ContextReport = {
  budget: ContextBudget;
  layers: ContextReportLayer[];
  /** Sum of layer tokens (excludes output reserve). */
  occupiedTokens: number;
  stubbedToolResults: number;
  needsCompaction: boolean;
  /**
   * Where budget.windowTokens came from for this assembly.
   * Hosts set this after assembleContext; refresh preserves it.
   */
  windowSource?: ContextWindowSource;
};

/**
 * Derived compacted window + thread brief. Regenerable; not authoritative history.
 * Full movie remains the ledger. Written in M4; M2 assembler accepts null.
 */
export type Snapshot = {
  threadId: string;
  /** Ledger seq this snapshot covers through (inclusive). */
  throughSeq: number;
  model: string;
  /** Prompt / assembler version for eval diffs. */
  promptVersion?: string;
  /** Short screenplay for the thread (goal, decisions, open questions). */
  brief: string;
  /** Compacted older turns summary kept in the model window. */
  summary: string;
  /**
   * Blob of the full text of every turn this snapshot covers (messages,
   * tool calls, tool results or their blob shas), so a compacted turn is
   * restorable with `recall` instead of lost. Absent on
   * snapshots written before it.
   */
  transcriptSha?: string;
  /**
   * Current contents of the files the compacted turns edited, read when the
   * snapshot was written (Workspace threads; newest edit last). Static until
   * the next compaction, so it stays in the cached prefix. Absent when none.
   */
  files?: SnapshotFile[];
  createdAt: string;
};

/** One file a compaction put back. `clipped`: the text was cut to fit its budget. */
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

/** Parse a snapshot from persisted JSON. Rejects malformed files. */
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
