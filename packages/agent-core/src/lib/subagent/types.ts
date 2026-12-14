/**
 * Sub-agent profile shapes, limits, and stripped tool lists.
 */

import {
  ASK_STRIPPED_TOOLS,
  BROWSER_TOOL_NAMES,
  CHILD_BUDGET_SHARE as LIMIT_CHILD_BUDGET_SHARE,
  MAX_CONCURRENT_SUBAGENTS as LIMIT_MAX_CONCURRENT,
  REPORT_MAX_CHARS,
  type ModelRole,
  type SubagentThoroughness,
} from '@agent/agent-models';

import type { ProfileThinking } from '../system1/effort';

export type SubagentContext =
  | 'none'
  | 'diff'
  | 'fork';

export type SubagentLimits = {
  maxIterations: number;
  maxToolCalls: number;
  maxWallMs: number;
  maxPromptTokens: number;
};

/**
 * Ceiling for real research and review. The effort level of a brief
 * (`childAllocation`) sets the child's actual limits below this, and its
 * prompt tokens are also capped at CHILD_BUDGET_SHARE of what the parent
 * has left, so children cannot outspend the parent.
 */
export const RESEARCH_LIMITS: SubagentLimits = {
  maxIterations: 200,
  maxToolCalls: 450,
  maxWallMs: 30 * 60_000,
  maxPromptTokens: 2_500_000,
};

export type SubagentProfile = {
  name: string;
  description: string;
  modelRole: ModelRole;
  thinking: ProfileThinking;
  tools: string[];
  limits: SubagentLimits;
  defaultThoroughness?: SubagentThoroughness;
  context: SubagentContext;
  rules: boolean;
  report: boolean;
  skills: string[];
  inheritPickedSkills: boolean;
  prompt: string;
  source: 'builtin' | 'user';
};

/** Never available to a child: no asking the user, no durable state, no nesting, no browser. */
export const CHILD_STRIPPED_TOOLS = [
  'delegate',
  'offer_choice',
  'memory',
  'plan',
  'todo',
  ...ASK_STRIPPED_TOOLS,
  ...BROWSER_TOOL_NAMES,
] as const;

/** Parallel children per parent run. Extra spawns wait for a slot. */
export const MAX_CONCURRENT_SUBAGENTS = LIMIT_MAX_CONCURRENT;

/**
 * Digest cap: the same number the child's report is held to, so a report
 * that keeps its bound reaches the parent whole. The full body also goes
 * to a blob.
 */
export const DIGEST_MAX_CHARS = REPORT_MAX_CHARS;

/** Share of the parent's remaining prompt budget one child may spend. */
export const CHILD_BUDGET_SHARE = LIMIT_CHILD_BUDGET_SHARE;

export const UNTRUSTED_SUBAGENT_BEGIN = 'UNTRUSTED_SUBAGENT_BEGIN';
export const UNTRUSTED_SUBAGENT_END = 'UNTRUSTED_SUBAGENT_END';
