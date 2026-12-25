/**
 * Harness limits: tool windows, sub-agent budgets, policy marks. One home per
 * quantity; derived pairs stay in sync (harness-limits.test.ts). Context marks
 * come from context.ts (compactionMarks, hardCapTokens).
 */
import type { SubagentThoroughness } from './subagent';

export const READ_WINDOW = {
  maxChars: 40_000,
  maxLines: 2_000,
  minLines: 200,
  maxLoadBytes: 1_000_000,
} as const;

export const GREP_WINDOW = {
  maxMatches: 100,
  maxChars: 12_000,
  lineMaxChars: 200,
  maxContext: 5,
} as const;

export const GLOB_MAX_RESULTS = 200;
/** Glob/grep walk cap; tools report when truncated. */
export const WALK_MAX_FILES = 20_000;

export const TERMINAL_WINDOW = {
  maxChars: 8_000,
  headChars: 2_000,
  timeoutMs: 300_000,
  maxTimeoutMs: 1_800_000,
} as const;
export const DIFF_MAX_CHARS = 12_000;

const READ_HEADER_SLACK_CHARS = 1_000;
const GREP_HEADER_SLACK_CHARS = 500;

/** Live cap must not re-cut a tool that already sized its output (read_file, grep). */
export function liveResultCapChars(toolName: string | undefined, fallback: number): number {
  if (toolName === 'read_file' || toolName === 'read_attachment') return Math.max(fallback, READ_WINDOW.maxChars + READ_HEADER_SLACK_CHARS);
  if (toolName === 'grep') return Math.max(fallback, GREP_WINDOW.maxChars + GREP_HEADER_SLACK_CHARS);
  return fallback;
}

export const FINDINGS_MAX = 1_000;
export const FINDING_CLAIM_MAX_CHARS = 400;
export const FINDING_EVIDENCE_MAX_CHARS = 200;

/** Child report and parent digest share this cap. */
export const REPORT_MAX_CHARS = 8_000;

export const BRIEF_USER_REQUEST_MAX_CHARS = 4_000;

export const MAX_CONCURRENT_SUBAGENTS = 4;

export const CHILD_BUDGET_SHARE = 0.25;

/** Tool-call budget per sub-agent thoroughness; matches the brief. */
export const THOROUGHNESS_TOOL_CALLS: Record<SubagentThoroughness, number> = {
  quick: 10,
  medium: 40,
  thorough: 120,
};

export const CHILD_TOKENS_PER_TOOL_CALL = 15_000;

const REPORT_CALL_RESERVE = 1;

export const CHILD_RUN = {
  maxRepeatedToolCalls: 3,
  toolTimeoutMs: 60_000,
} as const;

/** Stall/gate token marks (shares of prompt budget, with absolute caps and conserve variant). */
export const PROGRESS_MARKS = {
  stallRatio: 0.3,
  gateRatio: 0.5,
  stallMaxTokens: 750_000,
  gateMaxTokens: 1_250_000,
  stallMinIdleSteps: 4,
  conserve: {
    stallRatio: 0.2,
    gateRatio: 0.35,
    stallMaxTokens: 500_000,
    gateMaxTokens: 875_000,
  },
  maxGatedTurns: 2,
} as const;

/** Expected prompt pace by task class (advice scaling, not a hard stop). */
export const CLASS_PACE_TOKENS = {
  small: 600_000,
  medium: 2_000_000,
  long: 6_000_000,
} as const;

export const EFFORT_IDLE_FLOOR_STEPS = 3;

export const GUARD_LIMITS = {
  unknownToolStreak: 2,
  readsPerPath: 30,
  identicalOutcomes: 3,
  reportOnlyTurns: 2,
} as const;

export const BROWSER_LIMITS = {
  viewMaxChars: 24_000,
  networkMaxChars: 24_000,
  noteAfter: 5,
  stopAfter: 8,
  callMs: 45_000,
  askMs: 10_000,
  connectMs: 35_000,
  idleMs: 10 * 60_000,
  liveImages: 4,
  screenshotMaxBytes: 1024 * 1024,
} as const;

/** Task class promotion thresholds (never demoted). */
export const TASK_CLASS_MARKS = {
  medium: { steps: 12, editedFiles: 3, edits: 4, findings: 20 },
  long: { steps: 40, editedFiles: 8, edits: Number.POSITIVE_INFINITY, findings: 80 },
} as const;

export const CARD_MARKS = {
  quietSteps: 2,
  serialReadAdviceAfter: 4,
  recordDeltaTokens: 1_500,
  planStepsEvery: 5,
  planStaleEdits: 3,
} as const;

export type ChildLimits = {
  maxToolCalls: number;
  maxIterations: number;
  maxPromptTokens: number;
};

/** Child limits from thoroughness and parent budget share; null when nothing left. */
export function childAllocation(input: {
  profile: ChildLimits;
  thoroughness?: SubagentThoroughness;
  parentRemaining?: number;
  promised?: number;
}): ChildLimits | null {
  const { profile, thoroughness } = input;
  let maxToolCalls = profile.maxToolCalls;
  let maxIterations = profile.maxIterations;
  let maxPromptTokens = profile.maxPromptTokens;
  if (thoroughness) {
    const calls = THOROUGHNESS_TOOL_CALLS[thoroughness];
    maxToolCalls = Math.min(maxToolCalls, calls + REPORT_CALL_RESERVE);
    maxIterations = Math.min(maxIterations, maxToolCalls + 1);
    maxPromptTokens = Math.min(maxPromptTokens, calls * CHILD_TOKENS_PER_TOOL_CALL);
  }
  if (input.parentRemaining !== undefined) {
    const share = Math.floor(
      Math.max(0, input.parentRemaining - (input.promised ?? 0)) * CHILD_BUDGET_SHARE,
    );
    if (share <= 0) return null;
    maxPromptTokens = Math.min(maxPromptTokens, share);
  }
  return { maxToolCalls, maxIterations, maxPromptTokens };
}