import type {
  ChatCompletionTool,
  ChatCompletionFunctionTool,
} from 'openai/resources/chat/completions';

import type { ModeName, ToolContext, ToolRisk, ToolStage } from '@agent/agent-models';

import type { ToolTraits } from './traits';

/** How a Tool appears in a Mode. Omitted from `availability` = not in that Mode. */
export type ToolPresence = 'global' | 'optional' | 'browser';

export type ToolAvailability = {
  home?: ToolPresence;
  workspace?: ToolPresence;
};

/** Composer flags that gate `optional` (web search) and `browser` presence. */
export type ToolPresenceFlags = {
  webSearch: boolean;
  browser: boolean;
};

export const BOTH_GLOBAL: ToolAvailability = { home: 'global', workspace: 'global' };
export const BOTH_OPTIONAL: ToolAvailability = { home: 'optional', workspace: 'optional' };
export const BOTH_BROWSER: ToolAvailability = { home: 'browser', workspace: 'browser' };
export const WORKSPACE_GLOBAL: ToolAvailability = { workspace: 'global' };
export const WORKSPACE_BROWSER: ToolAvailability = { workspace: 'browser' };

export function toolPresentInMode(
  availability: ToolAvailability | undefined,
  mode: ModeName,
  flags: ToolPresenceFlags,
): boolean {
  const presence = availability?.[mode];
  if (presence === 'global') return true;
  if (presence === 'optional') return flags.webSearch;
  if (presence === 'browser') return flags.browser;
  return false;
}

/**
 * Guidance text injected into the system prompt per tool.
 * This is policy, not schema — kept separate from the OpenAI tool definition.
 */
export type ToolGuidance = {
  whenToUse: string[];
  whenNotToUse: string[];
  usage: string[];
};

/** What a tool's own result says happened, for the trace (see `Tool.classify`). */
export type ToolResultClass = {
  /** `error`: the tool ran but did not do what was asked (edit not applied, command blocked or killed). */
  outcome: 'ok' | 'error';
  /** run_terminal: the command's exit code. Non-zero is still `ok`: a failing test is often the point. */
  exitCode?: number;
};

export type Tool = {
  definition: ChatCompletionFunctionTool;
  guidance: ToolGuidance;
  /** Host approval / cron profiles key off this (default treated as read). */
  risk?: ToolRisk;
  stage?: ToolStage;
  /** Hard cap on result chars before the result joins the prompt. */
  outputCap?: number;
  /** Runs its own timeout (and process-tree kill); the loop's would race it. */
  ownsTimeout?: boolean;
  /** Web research: closes while the run's research gate is shut. */
  research?: boolean;
  /**
   * A gate that ships with the tool: the refusal text when this call must not
   * run, checked once the arguments parse. Refusals do not count toward
   * maxToolCalls.
   */
  admit?: (args: Record<string, unknown>, ctx: ToolContext) => string | null;
  /**
   * Reads the tool's own (shaped) result: did it do what was asked? Only
   * tools whose results carry a failure the trace cannot see otherwise.
   */
  classify?: (result: string) => ToolResultClass;
  /**
   * Home / Workspace membership. `optional` is the composer web-search flag;
   * `browser` is the composer Browser flag. Omitted = the Tool is not in that Mode.
   */
  availability?: ToolAvailability;
  /**
   * How the harness treats this tool's calls: what the task state counts
   * them as (an edit, a check, a read of a file) and how long their results
   * stay in the prompt. A tool that declares nothing is treated as a
   * generic call: no evidence, results leave with age.
   */
  traits?: ToolTraits;
  /** What the UI shows of the arguments, when the raw arguments are too long or noisy. */
  previewArgs?: (args: Record<string, unknown>) => unknown;
  execute: (
    args: Record<string, unknown>,
    ctx: ToolContext,
  ) => Promise<string>;
};

export type ToolRegistry = {
  definitions: ChatCompletionTool[];
  byName: Map<string, Tool>;
};

/**
 * The result of a web search.
 * This is the data structure returned by the web_search api.
 */
export type WebSearchResult = {
  title: string;
  url: string;
  content: string;
};

export type WebSearchResponse = {
  results: WebSearchResult[];
};

export type WebFetchResponse = {
  title: string;
  url?: string;
  content: string;
  links: string[];
};

/**
 * Skill metadata for the agent.
 * This is the metadata for a skill that the agent can use.
 */
export interface SkillMetadata {
  name: string;
  description: string;
}

export interface Skill extends SkillMetadata {
  instructions: string;
}
