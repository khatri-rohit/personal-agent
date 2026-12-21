/**
 * Tool and ToolRegistry types plus mode availability helpers shared by every builtin tool.
 */

import type {
  ChatCompletionTool,
  ChatCompletionFunctionTool,
} from 'openai/resources/chat/completions';

import type { ModeName, ToolContext, ToolRisk, ToolStage } from '@agent/agent-models';

import type { ToolTraits } from './traits';

export type ToolPresence = 'global' | 'optional' | 'browser';

export type ToolAvailability = {
  home?: ToolPresence;
  workspace?: ToolPresence;
};

export type ToolPresenceFlags = {
  webSearch: boolean;
  browser: boolean;
};

export const BOTH_GLOBAL: ToolAvailability = { home: 'global', workspace: 'global' };
export const BOTH_OPTIONAL: ToolAvailability = { home: 'optional', workspace: 'optional' };
export const BOTH_BROWSER: ToolAvailability = { home: 'browser', workspace: 'browser' };
export const WORKSPACE_GLOBAL: ToolAvailability = { workspace: 'global' };
export const WORKSPACE_BROWSER: ToolAvailability = { workspace: 'browser' };

/** Whether a tool is present in a mode given composer flags. */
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

export type ToolGuidance = {
  whenToUse: string[];
  whenNotToUse: string[];
  usage: string[];
};

export type ToolResultClass = {
  outcome: 'ok' | 'error';
  exitCode?: number;
};

export type Tool = {
  definition: ChatCompletionFunctionTool;
  guidance: ToolGuidance;
  risk?: ToolRisk;
  stage?: ToolStage;
  outputCap?: number;
  ownsTimeout?: boolean;
  research?: boolean;
  admit?: (args: Record<string, unknown>, ctx: ToolContext) => string | null;
  classify?: (result: string) => ToolResultClass;
  availability?: ToolAvailability;
  traits?: ToolTraits;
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

/** A fresh registry for a tools-off model call: no definitions, nothing callable. */
export function noTools(): ToolRegistry {
  return { definitions: [], byName: new Map() };
}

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

export interface SkillMetadata {
  name: string;
  description: string;
}

export interface Skill extends SkillMetadata {
  instructions: string;
}
