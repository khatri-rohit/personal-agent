/** Per-run iteration, tool, token, and wall-clock caps; Home defaults and host merge. */
export const DEFAULT_LIMITS = {
  maxIterations: 40,
  maxToolCalls: 80,
  maxRepeatedToolCalls: 2,
  toolTimeoutMs: 45_000,
} as const;

export type AgentLimits = {
  maxIterations?: number;
  maxToolCalls?: number;
  maxRepeatedToolCalls: number;
  toolTimeoutMs: number;
  maxPromptTokens?: number;
  maxWallMs?: number;
};

/** Share of maxPromptTokens at which the loop nudges the model to wrap up. */
export const BUDGET_WARN_RATIO = 0.8;

/**
 * Merge host overrides. When the host passes a limits object, omitted
 * iteration/tool caps stay uncapped (do not fall back to Home defaults).
 * When the host passes nothing, Home defaults apply.
 */
export function resolveLimits(partial?: Partial<AgentLimits>): AgentLimits {
  if (!partial) {
    return { ...DEFAULT_LIMITS };
  }
  return {
    maxRepeatedToolCalls:
      partial.maxRepeatedToolCalls ?? DEFAULT_LIMITS.maxRepeatedToolCalls,
    toolTimeoutMs: partial.toolTimeoutMs ?? DEFAULT_LIMITS.toolTimeoutMs,
    ...(partial.maxIterations !== undefined
      ? { maxIterations: partial.maxIterations }
      : {}),
    ...(partial.maxToolCalls !== undefined
      ? { maxToolCalls: partial.maxToolCalls }
      : {}),
    ...(partial.maxPromptTokens !== undefined
      ? { maxPromptTokens: partial.maxPromptTokens }
      : {}),
    ...(partial.maxWallMs !== undefined
      ? { maxWallMs: partial.maxWallMs }
      : {}),
  };
}
