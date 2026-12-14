import type { ToolStage } from '@agent/agent-models';

import { pathFromToolArgs } from '../loop/call-identity';
import type { Tool } from './types';

/**
 * How the harness treats a tool's calls: what the task state counts them as
 * (evidence, the working set, the done check) and how long their results
 * stay in the prompt. A tool declares these (`Tool.traits`); the task state
 * and the working set read them, so adding a tool does not mean editing the
 * core, and a tool that declares nothing gets the generic treatment.
 *
 * Each Tool declares its traits. Offline readers (tests, a trace with no
 * registry) use `builtinToolTraits`, which reads the catalog plus host-bound
 * tools that are not in `listTools`.
 */

/** What a call does for the task. */
export type ToolEffect =
  /** Looks at something (a file, a search, the web). */
  | 'read'
  /** Changes the workspace: counts as an edit, and needs a check after it. */
  | 'change'
  /** Runs something; a call that `isCheck` verifies the edits before it. */
  | 'command'
  /** Acts on a web page (a click, typing). Evidence when it led to a new page. */
  | 'act'
  /** Records a finding (the task record). */
  | 'record'
  /** Hands work to a sub-agent; its report cost a whole run. */
  | 'subagent';

export type ToolArgs = Record<string, unknown>;

export type ToolTraits = {
  effect?: ToolEffect;
  /** The workspace file a call is about (canonical path), or null. */
  file?: (args: ToolArgs) => string | null;
  /** `command` tools: this call is a project check (build, typecheck, test, lint). */
  isCheck?: (args: ToolArgs) => boolean;
  /**
   * What identifies the call for "the same thing again": a later result with
   * the same key replaces this one in the prompt (the same command re-run,
   * the same file's diff taken again). For a `command` it is also the text
   * the task state records.
   */
  repeatKey?: (args: ToolArgs) => string | null;
  /**
   * Tools whose results replace each other: with the same group and
   * `repeatKey`, a later result of any of them replaces an earlier one (any
   * newer view of the page replaces an older one). Default: the tool's name.
   */
  repeatGroup?: string;
  /**
   * The result is from a call that ran: with `repeatKey`, a refused or
   * blocked call replaces nothing. Default: it ran. (Whether a change
   * landed is its stored outcome, not this.)
   */
  ran?: (result: string) => boolean;
  /**
   * The lines of the file a result shows, for tools that return a window of
   * a file's own content. A later window that covers this one replaces it,
   * and only these results count as the file being read.
   */
  lineRange?: (result: string) => { from: number; to: number; of?: number } | null;
  /**
   * How results leave the prompt. By default a result stays until the whole
   * prompt passes the in-run high mark, then leaves in value order (other
   * results, then file views, then files read back), or when superseded.
   * - `never`: live state (the plan, todos, a loaded skill) or a sub-agent
   *   report; the working set does not remove them.
   * - `no_aging`: material under judgement (a diff). Past the mark it leaves
   *   after other results and file views read once; or when the same call
   *   is made again.
   */
  residency?: 'never' | 'no_aging';
  /**
   * `workspace`: the result changes only when the workspace does (a file
   * read, a search). An identical call is answered with a pointer to the
   * result already in the prompt, and a successful change makes it a fresh
   * call again.
   * `page`: the result depends on a live web page, which the user and the
   * site change too. The arguments cannot say whether a call repeats, so the
   * page guard judges it by the page it returned (loop/page-guard.ts).
   */
  dependsOn?: 'workspace' | 'page';
  /** `page` tools: repeating the call is waiting, not a loop. */
  waits?: true;
  /**
   * `page` tools that look at the tab without returning it (a screenshot,
   * the network log, a highlight). They still run one at a time on the
   * page; they do not count as a circle and do not carry the page view.
   */
  observe?: true;
  /** The stored result a call brings back (its sha256), for a tool that restores removed results. */
  restores?: (args: ToolArgs) => string | null;
};

export type TraitsOf = (toolName: string) => ToolTraits | undefined;

/** Tool call arguments as an object; anything else reads as no arguments. */
export function toolArgs(args: unknown): ToolArgs {
  return args !== null && typeof args === 'object' && !Array.isArray(args) ? (args as ToolArgs) : {};
}

function text(args: ToolArgs, key: string): string {
  const value = args[key];
  return typeof value === 'string' ? value.trim() : '';
}

/** Words that make a command a project check. */
const CHECK_RE =
  /\b(test|tests|typecheck|type-check|tsc|lint|eslint|build|compile|check|vet|clippy|vitest|jest|pytest|mocha)\b/i;
/** Commands that only look around, whatever their arguments contain. */
const LOOK_ONLY_RE = /^(ls|dir|cat|type|head|tail|echo|pwd|cd|find|git|which|where|tree)\b/i;

/**
 * A project check: build, typecheck, test, lint or compile. Only a check
 * that ran verifies edits; `git status` or `nx show project` do not.
 */
export function isCheckCommand(command: string): boolean {
  return namesCheck(command) && !exitCodeMasked(command.trim());
}

/** The command names a check (build, test, …), whether or not its exit code can be trusted. */
export function namesCheck(command: string): boolean {
  const trimmed = command.trim();
  return trimmed.length > 0 && !LOOK_ONLY_RE.test(trimmed) && CHECK_RE.test(trimmed);
}

/** Appended to a check whose exit code is masked, so the model knows why it did not count. */
export const MASKED_CHECK_NOTE =
  '(note) This does not count as a check: `||`, `;`, `&` or `|` can hide the check\'s own exit code. Run the check command on its own.';

/** Redirections whose `&` is not a command separator: `2>&1`, `>&2`, `&>`, `&>>`. */
const AMPERSAND_REDIRECT_RE = /\d*>&\d*|&>>?/g;

/**
 * The command's exit code may not be the check's: `npm test || echo FAIL`
 * exits 0 on a failing test, as do `npm test; echo done`, a backgrounded
 * `npm test & echo done` and a pipe into another command (the pipe's exit is
 * the last command's in bash and sh). Such a command is not a check, so
 * its edits stay unchecked and the card keeps asking for the plain command.
 * `&&` is fine: it stops at the first failure and exits with its code.
 * Quoted text is ignored (`--grep "a|b"`).
 */
export function exitCodeMasked(command: string): boolean {
  const unquoted = command.replace(/"[^"]*"|'[^']*'/g, '""').replace(AMPERSAND_REDIRECT_RE, ' ');
  return /\|\||;|\|/.test(unquoted) || /(^|[^&])&([^&]|$)/.test(unquoted);
}

/** The window a file read shows, from its `[lines a–b of N]` header. */
export function fileLineRange(result: string): { from: number; to: number; of?: number } | null {
  const match = /^\[lines (\d+)–(\d+) of (\d+)/.exec(result);
  return match ? { from: Number(match[1]), to: Number(match[2]), of: Number(match[3]) } : null;
}

/** A terminal result from a command that executed: `cwd: …` then `exit <n>` or `signal <name>`. */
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
  restores: (args) => text(args, 'sha256').toLowerCase() || null,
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
  isCheck: (args) => isCheckCommand(text(args, 'command')),
  repeatKey: (args) => text(args, 'command') || null,
  ran: terminalRan,
};
export const RECORD_FINDING_TRAITS: ToolTraits = { effect: 'record' };
export const DELEGATE_TRAITS: ToolTraits = { effect: 'subagent', residency: 'never' };
export const READ_THREAD_TRAITS: ToolTraits = {
  effect: 'read',
  repeatKey: (args) => {
    const id = text(args, 'thread_id');
    return id ? `${id}|${String(args.from ?? 1)}|${String(args.part ?? 1)}` : null;
  },
  ran: (result) => !result.startsWith('Error:'),
};

/** Host-bound tools are not in `listTools`; factories attach these same objects. */
const HOST_TOOL_TRAITS: Record<string, ToolTraits> = {
  session_search: READ_TRAITS,
  read_thread: READ_THREAD_TRAITS,
  plan: LIVE_STATE_TRAITS,
  todo: LIVE_STATE_TRAITS,
};

type TraitCatalog = () => Iterable<{ definition: { function: { name: string } }; traits?: ToolTraits }>;

let traitCatalog: TraitCatalog | undefined;

/** Registry binds this once so offline readers see what the Tools declare. */
export function bindTraitCatalog(catalog: TraitCatalog): void {
  traitCatalog = catalog;
}

/** Traits for a tool name; undefined for a name the harness does not ship. */
export function builtinToolTraits(toolName: string): ToolTraits | undefined {
  if (traitCatalog) {
    for (const tool of traitCatalog()) {
      if (tool.definition.function.name === toolName && tool.traits) return tool.traits;
    }
  }
  return Object.hasOwn(HOST_TOOL_TRAITS, toolName) ? HOST_TOOL_TRAITS[toolName] : undefined;
}

/** Names that have declared traits (catalog + host-bound). */
export function builtinTraitNames(): string[] {
  const names = new Set(Object.keys(HOST_TOOL_TRAITS));
  if (traitCatalog) {
    for (const tool of traitCatalog()) {
      if (tool.traits) names.add(tool.definition.function.name);
    }
  }
  return [...names];
}

/**
 * Traits for the tools of one run: what a tool declares on itself wins, then
 * the catalog. `declared` is the run's registry lookup.
 */
export function traitsResolver(declared: (toolName: string) => ToolTraits | undefined): TraitsOf {
  return (toolName) => declared(toolName) ?? builtinToolTraits(toolName);
}

/** What a run can do, from what its tools declare (not from their names). */
export type RunCapabilities = {
  /** A tool changes the workspace. */
  edit: boolean;
  /** A tool runs commands, so edits can be checked. */
  check: boolean;
  /** A tool records findings. */
  record: boolean;
  /** A tool hands work to a sub-agent. */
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

/** A tool without a declared stage (e.g. a future MCP tool) is scheduled as mutate, the strictest class. */
export function toolStage(tool: Pick<Tool, 'stage'>): ToolStage {
  return tool.stage ?? 'mutate';
}
