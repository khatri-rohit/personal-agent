import type { SubagentLimits } from '../types';

/**
 * Ceiling for real research and review. The effort level of a brief
 * (childAllocation) sets the child's actual limits below this, and its
 * prompt tokens are also capped at CHILD_BUDGET_SHARE of what the parent
 * has left, so children cannot outspend the parent.
 */
export const RESEARCH_LIMITS: SubagentLimits = {
  maxIterations: 200,
  maxToolCalls: 450,
  maxWallMs: 30 * 60_000,
  maxPromptTokens: 2_500_000,
};
