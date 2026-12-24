/**
 * Tool trait shapes and resolvers: what each call means for task state,
 * repeats, residency, and offline catalog lookup.
 */

import type { ToolStage } from '@agent/agent-models';

import { pathFromToolArgs } from './call-identity';
import type { Tool } from './types';

type ToolEffect =
  | 'read'
  | 'change'
  | 'command'
  | 'act'
  | 'record'
  | 'subagent';

export type ToolArgs = Record<string, unknown>;

export type ToolTraits = {
  effect?: ToolEffect;
  file?: (args: ToolArgs) => string | null;
  isCheck?: (args: ToolArgs) => boolean;
  repeatKey?: (args: ToolArgs) => string | null;
  repeatGroup?: string;
  ran?: (result: string) => boolean;
  lineRange?: (result: string) => { from: number; to: number; of?: number } | null;
  residency?: 'never' | 'no_aging';
  dependsOn?: 'workspace' | 'page';
  waits?: true;
  observe?: true;
  restores?: (args: ToolArgs) => string | null;
};

export type TraitsOf = (toolName: string) => ToolTraits | undefined;

export function toolArgs(args: unknown): ToolArgs {
  return args !== null && typeof args === 'object' && !Array.isArray(args)
    ? (args as ToolArgs)
    : {};
}

/** One string argument, trimmed; '' when it is absent or not a string. */
export function textArg(args: ToolArgs, key: string): string {
  const value = args[key];
  return typeof value === 'string' ? value.trim() : '';
}

/** Raw tool-call arguments as a plain object; {} when they are not JSON or not an object. */
export function parseToolArgs(raw: string): ToolArgs {
  try {
    return toolArgs(JSON.parse(raw));
  } catch {
    return {};
  }
}

const CHECK_RE =
  /\b(test|tests|typecheck|type-check|tsc|lint|eslint|build|compile|check|vet|clippy|vitest|jest|pytest|mocha)\b/i;
const LOOK_ONLY_RE = /^(ls|dir|cat|type|head|tail|echo|pwd|cd|find|git|which|where|tree)\b/i;

/** True when a terminal command counts as a project check that ran. */
export function isCheckCommand(command: string): boolean {
  return namesCheck(command) && !exitCodeMasked(command.trim());
}

/** True when the command names a check (test, lint, build, …). */
export function namesCheck(command: string): boolean {
  const trimmed = command.trim();
  return trimmed.length > 0 && !LOOK_ONLY_RE.test(trimmed) && CHECK_RE.test(trimmed);
}

export const MASKED_CHECK_NOTE =
  "(note) This does not count as a check: `||`, `;`, `&` or `|` can hide the check's own exit code. Run the check command on its own.";

const AMPERSAND_REDIRECT_RE = /\d*>&\d*|&>>?/g;

const TRIMMED_RE = /\|\s*(tail|cat)(\s+(-\S+|\d+))*\s*$/;

/** `npm test | tail -20`: only shortened, so run_terminal can still report the check's own exit code. */
export function onlyTrimmed(command: string): boolean {
  return TRIMMED_RE.test(command);
}

/** True when shell syntax may hide the check command's exit code. */
export function exitCodeMasked(command: string): boolean {
  const unquoted = command.replace(TRIMMED_RE, '').replace(/"[^"]*"|'[^']*'/g, '""').replace(AMPERSAND_REDIRECT_RE, ' ');
  return /\|\||;|\|/.test(unquoted) || /(^|[^&])&([^&]|$)/.test(unquoted);
}

export function fileLineRange(result: string): { from: number; to: number; of?: number } | null {
  const match = /^\[lines (\d+)–(\d+) of (\d+)/.exec(result);
  return match ? { from: Number(match[1]), to: Number(match[2]), of: Number(match[3]) } : null;
}

/** Starts what read_file says about an image. The picture itself is not in the text, so such a read is never answered with a pointer to an earlier one. */
export const IMAGE_READ_PREFIX = '[image ';

export function terminalRan(result: string): boolean {
  const [first = '', second = ''] = result.split('\n', 2);
  return first.startsWith('cwd:') && /^(exit|signal) /.test(second.trim());
}

export const READ_TRAITS: ToolTraits = { effect: 'read' };
export const SEARCH_TRAITS: ToolTraits = { effect: 'read', dependsOn: 'workspace' };
export const LIVE_STATE_TRAITS: ToolTraits = { residency: 'never' };

export const READ_FILE_TRAITS: ToolTraits = {
  effect: 'read',
  file: pathFromToolArgs,
  lineRange: fileLineRange,
  dependsOn: 'workspace',
};
export const RECALL_TRAITS: ToolTraits = {
  effect: 'read',
  restores: (args) => textArg(args, 'sha256').toLowerCase() || null,
};
export const DIFF_TRAITS: ToolTraits = {
  effect: 'read',
  file: (args) => pathFromToolArgs(args),
  repeatKey: (args) => pathFromToolArgs(args) ?? '*',
  residency: 'no_aging',
};
export const EDIT_FILE_TRAITS: ToolTraits = { effect: 'change', file: pathFromToolArgs };
export const RUN_TERMINAL_TRAITS: ToolTraits = {
  effect: 'command',
  isCheck: (args) => isCheckCommand(textArg(args, 'command')),
  repeatKey: (args) => textArg(args, 'command') || null,
  ran: terminalRan,
};
export const RECORD_FINDING_TRAITS: ToolTraits = { effect: 'record' };
export const DELEGATE_TRAITS: ToolTraits = { effect: 'subagent', residency: 'never' };
export const READ_THREAD_TRAITS: ToolTraits = {
  effect: 'read',
  repeatKey: (args) => {
    const id = textArg(args, 'thread_id');
    return id ? `${id}|${String(args.from ?? 1)}|${String(args.part ?? 1)}` : null;
  },
  ran: (result) => !result.startsWith('Error:'),
};

export const READ_ATTACHMENT_TRAITS: ToolTraits = {
  effect: 'read',
  repeatKey: (args) => {
    const id = textArg(args, 'file_id');
    return id ? `${id}|${String(args.offset ?? 1)}|${String(args.limit ?? '')}` : null;
  },
  ran: (result) => !result.startsWith('Error:'),
};

const HOST_TOOL_TRAITS: Record<string, ToolTraits> = {
  session_search: READ_TRAITS,
  read_thread: READ_THREAD_TRAITS,
  read_attachment: READ_ATTACHMENT_TRAITS,
  plan: LIVE_STATE_TRAITS,
  todo: LIVE_STATE_TRAITS,
};

type TraitCatalog = () => Iterable<{ definition: { function: { name: string } }; traits?: ToolTraits }>;

let traitCatalog: TraitCatalog | undefined;

/** Lets offline readers resolve traits from the live builtin catalog. */
export function bindTraitCatalog(catalog: TraitCatalog): void {
  traitCatalog = catalog;
}

export function builtinToolTraits(toolName: string): ToolTraits | undefined {
  if (traitCatalog) {
    for (const tool of traitCatalog()) {
      if (tool.definition.function.name === toolName && tool.traits) return tool.traits;
    }
  }
  return Object.hasOwn(HOST_TOOL_TRAITS, toolName) ? HOST_TOOL_TRAITS[toolName] : undefined;
}

export function builtinTraitNames(): string[] {
  const names = new Set(Object.keys(HOST_TOOL_TRAITS));
  if (traitCatalog) {
    for (const tool of traitCatalog()) {
      if (tool.traits) names.add(tool.definition.function.name);
    }
  }
  return [...names];
}

/** Per-run lookup: tool object traits, else catalog fallback. */
export function traitsResolver(declared: (toolName: string) => ToolTraits | undefined): TraitsOf {
  return (toolName) => declared(toolName) ?? builtinToolTraits(toolName);
}

export type RunCapabilities = {
  edit: boolean;
  check: boolean;
  record: boolean;
  delegate: boolean;
};

export function runCapabilities(toolNames: Iterable<string>, traitsOf: TraitsOf): RunCapabilities {
  const effects = new Set([...toolNames].map((name) => traitsOf(name)?.effect));
  return {
    edit: effects.has('change'),
    check: effects.has('command'),
    record: effects.has('record'),
    delegate: effects.has('subagent'),
  };
}

/** Scheduling stage; undeclared tools default to `mutate`. */
export function toolStage(tool: Pick<Tool, 'stage'>): ToolStage {
  return tool.stage ?? 'mutate';
}
