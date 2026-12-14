/** In-run tool result residency, stubbing, cards, and eviction choices. */
import type {
  ChatCompletionMessageParam,
  ChatCompletionTool,
} from 'openai/resources/chat/completions';

import {
  CHARS_PER_TOKEN,
  type ContextBudget,
  type SnapshotFile,
} from '@agent/agent-models';

import { estimatePromptTokens } from '../model/estimate-prompt-tokens';
import {
  builtinToolTraits,
  fileLineRange,
  type ToolTraits,
  type TraitsOf,
} from '../tools/traits';
import { sha256Text } from '../tools/web/source';
import { argsPreview, toolCallIndex, type ToolCallInfo } from './outcome-card';
import { chooseRemovals, reshapeCost, type ReshapeCost } from './reshape-cost';
import { restoredFilesSection } from './restore-files';

/** Tool results smaller than this are not worth a card. */
export const MIN_EVICT_CHARS = 800;
/** Text a removed tool result starts with. */
export const CARD_PREFIX = '(evicted)';
/**
 * Note appended to a re-read past the run's re-read budget. The content is
 * served once; the next free working-set pass cards it (with its sha).
 */
export const EPHEMERAL_NOTE =
  "(ephemeral re-read) This re-read is past the run's budget. It leaves the prompt after this turn. Record what you need now. The card that replaces this result keeps a sha256; recall it for the full text.";
const SKILL_CARD_PREFIX = '(skill card)';
const UNCHANGED_PREFIX = '(unchanged';
const RECAP_PREFIX = '(compacted progress)';
const RECAP_NOTES: Record<Recap['kind'], string> = {
  summarized:
    'Earlier steps of this run, summarized. Re-read files before relying on old contents; recall a sha256 for an exact earlier result.',
  condensed:
    'Earlier steps of this run, condensed. Re-read files before relying on old contents; recall a sha256 for an exact earlier result.',
};
const RECAP_MAX_CHARS = 8_000;

export type Recap = {
  readonly kind: 'summarized' | 'condensed';
  readonly body: string;
  readonly skills: readonly string[];
  readonly files: readonly SnapshotFile[];
};

/** The one message a recap is in the prompt. */
export function renderRecap(recap: Recap): ChatCompletionMessageParam {
  const parts = [`${RECAP_PREFIX}\n${RECAP_NOTES[recap.kind]}\n${recap.body}`];
  if (recap.skills.length > 0) {
    parts.push(
      `Skills loaded in these steps (their instructions are no longer above; load again with load_skill before relying on them): ${recap.skills.join(', ')}`,
    );
  }
  let content = parts.join('\n');
  if (recap.files.length > 0)
    content += `\n\n${restoredFilesSection(recap.files)}`;
  return { role: 'assistant', content };
}

function stepsStart(runStart: number, prior: Recap | null): number {
  return prior ? runStart + 1 : runStart;
}
const RECAP_HEADER_CHARS = 180;
const STEP_PREFIX_CHARS = 12;

/** The result is in the prompt as it was, not as a card or a pointer. */
export function isResident(content: string): boolean {
  return (
    !content.startsWith(CARD_PREFIX) &&
    !content.startsWith(SKILL_CARD_PREFIX) &&
    !content.startsWith('(stub)') &&
    !content.startsWith(UNCHANGED_PREFIX)
  );
}

function editCard(content: string): string {
  const header = content.split('\n\n')[0] ?? content;
  return `${header}\n(hunk evicted)`;
}

function parseArgs(raw: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

/**
 * Paths whose latest file read (a result that is a window of the file's own
 * content: its tool has `lineRange`) is still resident in full in the
 * prompt (not a card, stub or unchanged-pointer). The harness card lists
 * only these, so it never claims content the model can no longer see.
 */
export function residentReadPaths(
  messages: ChatCompletionMessageParam[],
  traitsOf: TraitsOf = builtinToolTraits,
): Set<string> {
  const calls = toolCallIndex(messages);
  const latest = new Map<string, boolean>();
  for (const message of messages) {
    if (message.role !== 'tool' || typeof message.content !== 'string')
      continue;
    const info = calls.get(message.tool_call_id);
    const traits = info ? traitsOf(info.name) : undefined;
    if (!traits?.lineRange) continue;
    const path = traits.file?.(parseArgs(info!.args)) ?? null;
    if (path) latest.set(path, isResident(message.content));
  }
  return new Set(
    [...latest].filter(([, resident]) => resident).map(([path]) => path),
  );
}

export type EvictionReason = 'superseded' | 'cited' | 'budget' | 'ephemeral';

function reportShas(
  messages: ChatCompletionMessageParam[],
  calls: Map<string, ToolCallInfo>,
  traitsOf: TraitsOf,
): Set<string> {
  const shas = new Set<string>();
  for (const message of messages) {
    if (message.role !== 'tool' || typeof message.content !== 'string')
      continue;
    const info = calls.get(message.tool_call_id);
    if (!info || traitsOf(info.name)?.effect !== 'subagent') continue;
    for (const match of message.content.matchAll(/reportSha=([a-f0-9]{64})/g))
      shas.add(match[1]!);
  }
  return shas;
}

function isReport(
  traits: ToolTraits | undefined,
  args: Record<string, unknown>,
  shas: Set<string>,
): boolean {
  if (traits?.effect === 'subagent') return true;
  const restored = traits?.restores?.(args);
  return typeof restored === 'string' && shas.has(restored);
}

export type EvictionResult = {
  evicted: number;
  beforeTokens: number;
  afterTokens: number;
  toolCallIds: string[];
  byReason: Partial<Record<EvictionReason, string[]>>;
};

export type WorkingSetView = {
  iteration: number;
  callIteration(toolCallId: string): number | undefined;
  lastTouch(path: string): number | undefined;
  isUnchecked(path: string): boolean;
  isCited?(path: string): boolean;
  isRestored?(path: string): boolean;
  isEphemeralCall?(toolCallId: string): boolean;
};

export type EvictionCandidate = {
  index: number;
  toolCallId: string;
  info: ToolCallInfo | undefined;
  traits: ToolTraits | undefined;
  chars: number;
  touch: number;
  path: string | null;
  superseded: boolean;
  cited: boolean;
  restored: boolean;
  pinned: boolean;
  ephemeralDue: boolean;
};

function workingSetCard(
  candidate: EvictionCandidate,
  content: string,
  sha: string,
  reason: EvictionReason,
): string {
  const name = candidate.info?.name ?? 'tool';
  const args = candidate.info ? ` ${argsPreview(candidate.info.args)}` : '';
  const range = candidate.traits?.lineRange?.(content) ?? null;
  const lines = range ? ` [${range.from}–${range.to}]` : '';
  return `${CARD_PREFIX} ${name}${args}${lines} · ${reason} · ${content.length} chars · sha256:${sha}`;
}

/**
 * The card for a result that never joined the prompt because the turn was
 * already at the window guard (flags.windowGuard). Same `(evicted)` prefix
 * as a working-set card, so every reader (`isResident`, the harness card's
 * working set, `context_shape`, the live stubbing pass) treats it as not in
 * view, and it names the sha that restores the stored text.
 */
export function windowCard(
  name: string,
  rawArgs: string | undefined,
  traits: ToolTraits | undefined,
  content: string,
  sha: string,
): string {
  const args = rawArgs ? ` ${argsPreview(rawArgs)}` : '';
  const range = traits?.lineRange?.(content) ?? null;
  const lines = range ? ` [${range.from}–${range.to}]` : '';
  return `${CARD_PREFIX} ${name}${args}${lines} · window · ${content.length} chars · sha256:${sha} (not added: the prompt was near the window; read it again in a later step, or recall the sha)`;
}

/**
 * A result the window guard may turn into a card. Not: live state or a
 * sub-agent report (`never`), a restore of stored text (the model asked
 * for that exact body), a change (its report is the receipt of an edit
 * already made), or a command (getting it back would re-run it).
 */
export function windowDeferrable(traits: ToolTraits | undefined): boolean {
  if (!traits) return true;
  if (traits.residency === 'never' || traits.restores) return false;
  return (
    traits.effect !== 'subagent' &&
    traits.effect !== 'change' &&
    traits.effect !== 'command'
  );
}

/**
 * Evict tool results from this run's prompt. Two modes.
 * Free (no size threshold; the caller keeps it only when it pays for the
 * cached prefix it breaks, `reshape-cost.ts`): superseded copies — a later resident read
 * covers the same lines of the same file (`lineRange`), or the same call was
 * made again (`repeatKey`: the same command, the same file's diff; only
 * calls that ran count). Nothing is lost: the newer copy is resident.
 * `marks` (the window guard only): past `marks.high`, one pass removes
 * results down to `marks.low`, cheapest loss first (what it costs to get
 * one back against what it costs to keep):
 * 1. other results (searches, web, commands, edit receipts), oldest first:
 *    their hits are read or their output re-run when they still matter;
 * 2. file views read once, least recently touched first (larger first on a
 *    tie);
 * 3. material under judgement (`no_aging`, a diff);
 * 4. file views the model already read back after a removal (`isRestored`),
 *    last: it paid a step to get them, so they are in use.
 * A removed file view a recorded finding cites is traced `cited` (the finding
 * stands for it), any other `budget`.
 * Never removed: a file edited since the last check, the results of the
 * newest `inRunKeepToolResults` steps, results a tool marks `never` (live state: the plan, todos, a
 * loaded skill), and sub-agent reports (and recalls of them), which would
 * cost a child run to get back. Edits never supersede reads (several edits
 * from one read are normal). Results from earlier turns are only superseded
 * (assembleContext already stubs them). Every card keeps a sha for recall.
 *
 * `freeOnly`: remove only superseded copies, whatever the size; the
 * boundary pass runs it at every assembly. A re-read past the run's budget
 * joins them there once the model has seen it (reason `ephemeral`): the
 * budget already decided it may not stay resident. A `marks` pass never
 * cards one: it runs before a model call, and the model is owed its one look.
 * `marks`: the window guard's pass (past `high`, down to `low`); without
 * it only superseded copies leave.
 *
 * Decide, then apply: `planWorkingSet` chooses (no I/O, the prompt is not
 * touched), `applyEvictions` stores the full texts and writes the cards. A
 * caller that weighs each removal against the cache it breaks (the
 * boundary pass) applies only the part of the plan that pays.
 */
export async function manageWorkingSet(
  messages: ChatCompletionMessageParam[],
  runStart: number,
  budget: ContextBudget,
  tools: ChatCompletionTool[],
  putBlob: (text: string) => Promise<string>,
  traitsOf: TraitsOf,
  view: WorkingSetView,
  options: { freeOnly?: boolean; marks?: { high: number; low: number } } = {},
): Promise<EvictionResult | null> {
  const plan = planWorkingSet(
    messages,
    runStart,
    budget,
    tools,
    traitsOf,
    view,
    options,
  );
  return plan
    ? applyEvictions(messages, plan.chosen, putBlob, tools, plan.beforeTokens)
    : null;
}

export type PlannedEviction = {
  candidate: EvictionCandidate;
  reason: EvictionReason;
  freedTokens: number;
};

/**
 * What `manageWorkingSet` would remove, and why, without touching the
 * prompt. Null when nothing is due. Rules as in `manageWorkingSet`.
 */
export function planWorkingSet(
  messages: ChatCompletionMessageParam[],
  runStart: number,
  budget: ContextBudget,
  tools: ChatCompletionTool[],
  traitsOf: TraitsOf,
  view: WorkingSetView,
  options: { freeOnly?: boolean; marks?: { high: number; low: number } } = {},
): { beforeTokens: number; chosen: PlannedEviction[] } | null {
  const beforeTokens = estimatePromptTokens(messages, tools);
  const overMark =
    options.marks !== undefined && beforeTokens > options.marks.high;
  if (!overMark && !options.freeOnly) return null;
  const low = options.marks?.low ?? 0;

  const calls = toolCallIndex(messages);
  const shas = reportShas(messages, calls, traitsOf);
  const laterReads = new Map<string, Array<{ from: number; to: number }>>();
  const laterCalls = new Set<string>();
  const candidates: EvictionCandidate[] = [];
  const keepSteps = Math.max(1, budget.inRunKeepToolResults);

  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i];
    if (message?.role !== 'tool' || typeof message.content !== 'string')
      continue;
    const content = message.content;
    if (!isResident(content)) continue;
    const info = calls.get(message.tool_call_id);
    const traits = info ? traitsOf(info.name) : undefined;
    const args = info ? parseArgs(info.args) : {};
    const inRun = i >= runStart;
    if (isReport(traits, args, shas)) continue;
    if (traits?.residency === 'never') continue;

    let superseded = false;
    const path =
      traits?.effect === 'read' ? (traits.file?.(args) ?? null) : null;
    const range = traits?.lineRange?.(content) ?? null;
    if (path && range) {
      const later = laterReads.get(path) ?? [];
      superseded = later.some((r) => r.from <= range.from && r.to >= range.to);
      if (!superseded) {
        later.push(range);
        laterReads.set(path, later);
      }
    } else if (traits?.repeatKey) {
      const key = traits.repeatKey(args);
      if (key && (traits.ran?.(content) ?? true)) {
        const callKey = `${traits.repeatGroup ?? info?.name ?? ''}|${key}`;
        superseded = laterCalls.has(callKey);
        laterCalls.add(callKey);
      }
    }
    if (content.length < MIN_EVICT_CHARS) continue;
    if (!inRun && !superseded) continue;

    const own = view.callIteration(message.tool_call_id) ?? view.iteration;
    const touch = path ? Math.max(own, view.lastTouch(path) ?? own) : own;
    const pinned =
      (path !== null && view.isUnchecked(path)) ||
      own > view.iteration - keepSteps;
    const ephemeralDue =
      inRun &&
      own < view.iteration &&
      view.isEphemeralCall?.(message.tool_call_id) === true;
    candidates.push({
      index: i,
      toolCallId: message.tool_call_id,
      info,
      traits,
      chars: content.length,
      touch,
      path,
      superseded,
      cited: inRun && path !== null && view.isCited?.(path) === true,
      restored: inRun && path !== null && view.isRestored?.(path) === true,
      pinned,
      ephemeralDue,
    });
  }

  const chosen = new Map<number, EvictionReason>();
  let tokens = beforeTokens;
  for (const candidate of candidates) {
    if (candidate.superseded) {
      chosen.set(candidate.index, 'superseded');
      tokens -= freedTokens(candidate);
    } else if (options.freeOnly && candidate.ephemeralDue) {
      chosen.set(candidate.index, 'ephemeral');
      tokens -= freedTokens(candidate);
    }
  }

  if (overMark) {
    const order = candidates
      .filter(
        (candidate) =>
          candidate.index >= runStart &&
          !candidate.pinned &&
          !chosen.has(candidate.index),
      )
      .sort(
        (a, b) =>
          removalRank(a) - removalRank(b) ||
          a.touch - b.touch ||
          b.chars - a.chars ||
          a.index - b.index,
      );
    for (const candidate of order) {
      if (tokens <= low) break;
      chosen.set(candidate.index, candidate.cited ? 'cited' : 'budget');
      tokens -= freedTokens(candidate);
    }
  }
  if (chosen.size === 0) return null;
  return {
    beforeTokens,
    chosen: candidates.flatMap((candidate) => {
      const reason = chosen.get(candidate.index);
      return reason
        ? [{ candidate, reason, freedTokens: freedTokens(candidate) }]
        : [];
    }),
  };
}

/**
 * Free working-set removals at a turn boundary, judged against the cache
 * they would break. Ephemeral re-reads always apply; superseded copies
 * apply only where `chooseRemovals` says the cut pays. Does not touch the
 * prompt: the caller applies `apply` and traces when `held`.
 */
export function planFreeWorkingSet(
  messages: ChatCompletionMessageParam[],
  runStart: number,
  budget: ContextBudget,
  tools: ChatCompletionTool[],
  traitsOf: TraitsOf,
  view: WorkingSetView,
  rideFrom: number,
  cachedThrough: number,
  share: number,
): {
  apply: PlannedEviction[];
  held: boolean;
  cost: ReshapeCost;
  beforeTokens: number;
} | null {
  const plan = planWorkingSet(
    messages,
    runStart,
    budget,
    tools,
    traitsOf,
    view,
    {
      freeOnly: true,
    },
  );
  if (!plan) return null;
  const required = plan.chosen.filter(
    (planned) => planned.reason === 'ephemeral',
  );
  const requiredFrom = Math.min(
    rideFrom,
    ...required.map((planned) => planned.candidate.index),
  );
  const choice = chooseRemovals({
    messages,
    removals: plan.chosen
      .filter((planned) => planned.reason !== 'ephemeral')
      .map((planned) => ({
        index: planned.candidate.index,
        freedTokens: planned.freedTokens,
        planned,
      })),
    rideFrom: requiredFrom,
    cachedThrough,
    share,
  });
  const apply = [...required, ...choice.made.map((made) => made.planned)];
  if (apply.length === 0 && choice.held.length === 0) return null;
  return {
    apply,
    held: choice.held.length > 0,
    cost: choice.cost,
    beforeTokens: plan.beforeTokens,
  };
}

/**
 * Apply planned removals to `messages` (the plan's prompt, unchanged since
 * it was made): each full text goes to the blob store, its card takes its
 * place. Null when the list is empty.
 */
export async function applyEvictions(
  messages: ChatCompletionMessageParam[],
  chosen: readonly PlannedEviction[],
  putBlob: (text: string) => Promise<string>,
  tools: ChatCompletionTool[],
  beforeTokens = estimatePromptTokens(messages, tools),
): Promise<EvictionResult | null> {
  const toolCallIds: string[] = [];
  const byReason: Partial<Record<EvictionReason, string[]>> = {};
  for (const { candidate, reason } of chosen) {
    const message = messages[candidate.index];
    if (
      message?.role !== 'tool' ||
      message.tool_call_id !== candidate.toolCallId
    )
      continue;
    if (typeof message.content !== 'string') continue;
    const content = message.content;
    const card =
      candidate.traits?.effect === 'change'
        ? editCard(content)
        : workingSetCard(candidate, content, await putBlob(content), reason);
    messages[candidate.index] = {
      role: 'tool',
      tool_call_id: message.tool_call_id,
      content: card,
    };
    toolCallIds.push(candidate.toolCallId);
    (byReason[reason] ??= []).push(candidate.toolCallId);
  }
  if (toolCallIds.length === 0) return null;
  return {
    evicted: toolCallIds.length,
    beforeTokens,
    afterTokens: estimatePromptTokens(messages, tools),
    toolCallIds,
    byReason,
  };
}

function freedTokens(candidate: EvictionCandidate): number {
  return Math.max(0, candidate.chars - 250) / CHARS_PER_TOKEN;
}

function removalRank(candidate: EvictionCandidate): number {
  if (candidate.restored) return 3;
  if (candidate.traits?.residency === 'no_aging') return 2;
  if (candidate.path !== null) return 1;
  return 0;
}

function textOf(content: ChatCompletionMessageParam['content']): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((part) =>
      'text' in part && typeof part.text === 'string' ? part.text : '',
    )
    .join('\n');
}

function clip(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

function outcomeLine(
  info: ToolCallInfo | undefined,
  traits: ToolTraits | undefined,
  content: string,
  storedSha?: string,
): string {
  const name = info?.name ?? 'tool';
  const args = info ? argsPreview(info.args) : '';
  const first = content.split('\n')[0] ?? '';
  let outcome: string;
  if (traits?.effect === 'change') {
    outcome = first;
  } else if (traits?.effect === 'command') {
    const exit = content
      .split('\n')
      .find((line) => /^(exit|signal) /.test(line));
    outcome = exit ?? first;
  } else {
    const sha = content.match(/sha256:([a-f0-9]{64})/)?.[1];
    outcome = sha ? `${content.length} chars, sha256:${sha}` : clip(first, 120);
  }
  const recall = storedSha ? ` · sha256:${storedSha}` : '';
  return `${name} ${args} → ${clip(outcome, 200)}${recall}`;
}

export type StepOf = (toolCallId: string) => number | undefined;

export type InRunCompactionResult = {
  beforeTokens: number;
  afterTokens: number;
  toolCallIds: string[];
  recap: Recap;
};

export type RecapWrite = { toolCallIds: string[]; recap: Recap };

/**
 * Where a mid-run compaction cuts this run: whole steps after the recap
 * (`prior`, the run's current one), keeping the newest
 * `inRunKeepToolResults` of them. Null when the run has nothing removable
 * yet (its own steps are all new, or it has none).
 */
export function runCut(
  messages: ChatCompletionMessageParam[],
  runStart: number,
  budget: ContextBudget,
  prior: Recap | null,
): { start: number; cutEnd: number } | null {
  const start = stepsStart(runStart, prior);
  const groupStarts: number[] = [];
  for (let i = start; i < messages.length; i++) {
    if (messages[i]?.role === 'assistant') groupStarts.push(i);
  }
  const keep = Math.max(1, budget.inRunKeepToolResults);
  const cutEnd = groupStarts[groupStarts.length - keep];
  if (groupStarts.length <= keep || cutEnd === undefined) return null;
  return { start, cutEnd };
}

/**
 * Replace this run's steps [start, cutEnd) and the prior recap with one
 * recap whose body is a model-written `summary` (the hard cap's
 * compaction; the summary already folds the prior body in). Skills and
 * files carry over from `prior`. Prompt-only, whole steps, so tool_call
 * pairing stays valid.
 */
export function replaceRunWithRecap(
  messages: ChatCompletionMessageParam[],
  runStart: number,
  start: number,
  cutEnd: number,
  summary: string,
  prior: Recap | null,
): RecapWrite {
  const toolCallIds: string[] = [];
  for (let i = start; i < cutEnd; i++) {
    const message = messages[i];
    if (message?.role === 'tool') toolCallIds.push(message.tool_call_id);
  }
  const recap: Recap = {
    kind: 'summarized',
    body: summary,
    skills: prior?.skills ?? [],
    files: prior?.files ?? [],
  };
  messages.splice(runStart, cutEnd - runStart, renderRecap(recap));
  return { toolCallIds, recap };
}

/**
 * The extractive fallback of a mid-run compaction: fold [start, cutEnd)
 * into recap lines, as the boundary pass does. Prompt-only.
 */
export async function foldRunRange(
  messages: ChatCompletionMessageParam[],
  runStart: number,
  start: number,
  cutEnd: number,
  prior: Recap | null,
  putBlob: (text: string) => Promise<string>,
  stepOf: StepOf,
  traitsOf: TraitsOf,
): Promise<RecapWrite> {
  return foldIntoRecap(
    messages,
    runStart,
    start,
    [[start, cutEnd]],
    prior,
    putBlob,
    stepOf,
    traitsOf,
  );
}

function residueChars(
  messages: ChatCompletionMessageParam[],
  from: number,
  to = messages.length,
): number {
  let chars = 0;
  for (let i = from; i < to; i++) {
    const message = messages[i];
    if (!message) continue;
    if (
      message.role === 'tool' &&
      typeof message.content === 'string' &&
      !isResident(message.content)
    ) {
      chars += message.content.length;
    } else if (message.role === 'assistant' && message.tool_calls) {
      for (const call of message.tool_calls) {
        if ('function' in call)
          chars += call.function.name.length + call.function.arguments.length;
      }
    }
  }
  return chars;
}

/**
 * Fold old steps that hold nothing resident any more (their results are all
 * cards, stubs or small) into the recap. The boundary pass calls it at
 * every assembly: it loses nothing but cards and old call arguments.
 * Unlike the recap fold, this cannot remove working-set content: a step that still has a resident
 * result, a sub-agent report, or live state (plan) stays where it is, and
 * the card-only steps before and after it fold. The newest
 * `inRunKeepToolResults` steps stay. Whole steps only, so tool_call pairing
 * stays valid. Prompt-only.
 *
 * `keepFindingCalls`: steps with a record_finding call stay too. Set when
 * the harness card is off: the calls' arguments are then the only copy of
 * the findings, and a recap line keeps only a preview of them.
 */
export async function foldResidue(
  messages: ChatCompletionMessageParam[],
  runStart: number,
  budget: ContextBudget,
  tools: ChatCompletionTool[],
  prior: Recap | null,
  options: {
    keepFindingCalls?: boolean;
    stepOf?: StepOf;
    traitsOf?: TraitsOf;
    putBlob?: (text: string) => Promise<string>;
    requireSaving?: boolean;
  } = {},
): Promise<InRunCompactionResult | null> {
  if (residueChars(messages, runStart) === 0) return null;
  const start = stepsStart(runStart, prior);
  const groupStarts: number[] = [];
  for (let i = start; i < messages.length; i++) {
    if (messages[i]?.role === 'assistant') groupStarts.push(i);
  }
  const removable =
    groupStarts.length - Math.max(1, budget.inRunKeepToolResults);
  const calls = toolCallIndex(messages);
  const traitsOf = options.traitsOf ?? builtinToolTraits;
  const ranges: Array<[number, number]> = [];
  let foldedResidue = 0;
  for (let g = 0; g < removable; g++) {
    const from = g === 0 ? start : groupStarts[g]!;
    const to = groupStarts[g + 1] ?? messages.length;
    const holdsLive = messages.slice(from, to).some((message) => {
      if (message.role !== 'tool' || typeof message.content !== 'string')
        return false;
      const name = calls.get(message.tool_call_id)?.name;
      const traits = name ? traitsOf(name) : undefined;
      if (traits?.effect === 'record' && options.keepFindingCalls) return true;
      if (traits?.residency === 'never')
        return message.content.length >= MIN_EVICT_CHARS;
      return (
        isResident(message.content) && message.content.length >= MIN_EVICT_CHARS
      );
    });
    if (holdsLive) continue;
    ranges.push([from, to]);
    foldedResidue += residueChars(messages, from, to);
  }
  if (ranges.length === 0) return null;
  if (options.requireSaving) {
    const lines = ranges.reduce(
      (sum, [from, to]) =>
        sum +
        recapLinesChars(
          messages,
          from,
          to,
          calls,
          traitsOf,
          options.putBlob !== undefined,
        ),
      0,
    );
    if (foldedResidue <= (prior ? 0 : RECAP_HEADER_CHARS) + lines) return null;
  }
  const beforeTokens = estimatePromptTokens(messages, tools);
  const { toolCallIds, recap } = await foldIntoRecap(
    messages,
    runStart,
    start,
    ranges,
    prior,
    options.putBlob,
    options.stepOf,
    traitsOf,
  );
  return {
    beforeTokens,
    afterTokens: estimatePromptTokens(messages, tools),
    toolCallIds,
    recap,
  };
}

/**
 * Card-only steps into the recap at a turn boundary, kept only when the
 * fold pays for the cached prefix it breaks. Runs on a copy; a held fold
 * leaves the live prompt alone so it can be weighed again next step.
 */
export async function planResidueFold(
  messages: ChatCompletionMessageParam[],
  runStart: number,
  budget: ContextBudget,
  tools: ChatCompletionTool[],
  prior: Recap | null,
  options: {
    keepFindingCalls?: boolean;
    stepOf?: StepOf;
    traitsOf?: TraitsOf;
    putBlob?: (text: string) => Promise<string>;
    rideFrom: number;
    cachedThrough: number;
    share: number;
  },
): Promise<
  | {
      kind: 'apply';
      folded: InRunCompactionResult;
      after: ChatCompletionMessageParam[];
    }
  | { kind: 'hold'; cost: ReshapeCost }
  | null
> {
  const after = messages.slice();
  const folded = await foldResidue(after, runStart, budget, tools, prior, {
    keepFindingCalls: options.keepFindingCalls,
    stepOf: options.stepOf,
    putBlob: options.putBlob,
    requireSaving: true,
    traitsOf: options.traitsOf,
  });
  if (!folded) return null;
  const cost = reshapeCost({
    before: messages,
    after,
    rideFrom: options.rideFrom,
    cachedThrough: options.cachedThrough,
    share: options.share,
  });
  if (cost.pays) return { kind: 'apply', folded, after };
  return { kind: 'hold', cost };
}

function recapLinesChars(
  messages: ChatCompletionMessageParam[],
  from: number,
  to: number,
  calls: Map<string, ToolCallInfo>,
  traitsOf: TraitsOf,
  storing: boolean,
): number {
  let chars = 0;
  for (let i = from; i < to; i++) {
    const message = messages[i];
    if (!message) continue;
    if (message.role === 'assistant') {
      const text = clip(textOf(message.content), 300);
      if (text) chars += STEP_PREFIX_CHARS + 'Note: '.length + text.length + 1;
    } else if (message.role === 'tool' && typeof message.content === 'string') {
      const info = calls.get(message.tool_call_id);
      const traits = info ? traitsOf(info.name) : undefined;
      const sha =
        storing && keepsBody(traits, message.content)
          ? STORED_SHA_SIZE
          : undefined;
      chars +=
        STEP_PREFIX_CHARS +
        outcomeLine(info, traits, message.content, sha).length +
        1;
    }
  }
  return chars;
}

const STORED_SHA_SIZE = '0'.repeat(64);

function keepsBody(traits: ToolTraits | undefined, content: string): boolean {
  return (
    traits?.effect !== 'change' &&
    content.length >= MIN_EVICT_CHARS &&
    isResident(content)
  );
}

async function foldIntoRecap(
  messages: ChatCompletionMessageParam[],
  runStart: number,
  start: number,
  ranges: Array<[number, number]>,
  prior: Recap | null,
  putBlob?: (text: string) => Promise<string>,
  stepOf?: StepOf,
  traitsOf: TraitsOf = builtinToolTraits,
): Promise<RecapWrite> {
  const calls = toolCallIndex(messages);
  const lines: string[] = prior?.body ? [prior.body] : [];
  const toolCallIds: string[] = [];
  const position = new Map<number, number>();
  for (let i = start; i < messages.length; i++) {
    if (messages[i]?.role === 'assistant') position.set(i, position.size + 1);
  }
  let step = 0;
  for (const [from, to] of ranges) {
    for (let i = from; i < to; i++) {
      const message = messages[i];
      if (!message) continue;
      if (message.role === 'assistant') {
        const firstCall = message.tool_calls?.[0]?.id;
        step =
          (firstCall !== undefined ? stepOf?.(firstCall) : undefined) ??
          position.get(i) ??
          step;
        const text = clip(textOf(message.content), 300);
        if (text) lines.push(`[step ${step}] Note: ${text}`);
      } else if (
        message.role === 'tool' &&
        typeof message.content === 'string'
      ) {
        const info = calls.get(message.tool_call_id);
        const traits = info ? traitsOf(info.name) : undefined;
        const keepBody =
          putBlob !== undefined && keepsBody(traits, message.content);
        const storedSha = keepBody ? await putBlob(message.content) : undefined;
        lines.push(
          `[step ${step}] ${outcomeLine(info, traits, message.content, storedSha)}`,
        );
        toolCallIds.push(message.tool_call_id);
      }
    }
  }

  let body = lines.join('\n');
  if (body.length > RECAP_MAX_CHARS) {
    const full = putBlob ? await putBlob(body) : undefined;
    const tail = body.slice(body.length - RECAP_MAX_CHARS);
    body = full
      ? `(Older steps of this run, in full: recall sha256:${full})\n…${tail.slice(tail.indexOf('\n') + 1)}`
      : `…\n${tail}`;
  }
  const recap: Recap = {
    kind: 'condensed',
    body,
    skills: prior?.skills ?? [],
    files: prior?.files ?? [],
  };
  const kept: ChatCompletionMessageParam[] = [];
  let at = start;
  for (const [from, to] of ranges) {
    kept.push(...messages.slice(at, from));
    at = to;
  }
  const cutEnd = Math.max(at, start);
  messages.splice(runStart, cutEnd - runStart, renderRecap(recap), ...kept);
  return { toolCallIds, recap };
}

const SEARCH_KEY = 'search|';

type LineRange = { from: number; to: number };

function canonicalArgs(args: Record<string, unknown>): string {
  return JSON.stringify(
    Object.keys(args)
      .sort()
      .map((key) => [key, args[key]]),
  );
}

/**
 * Answers a read_file or search (grep, glob) that returns exactly what an
 * earlier identical call returned, while that earlier result is still in
 * the prompt in full: the model gets a pointer instead of the same text
 * twice. Eviction and compaction call `forget`; a re-read of text that was
 * removed is then a restore (the caller traces it as `context_restored`):
 * `exact` for the same lines and text, `overlap` for lines that overlap
 * removed ones. An edit to the path invalidates its reads and every search;
 * any terminal command (formatters, codegen) invalidates everything, so a
 * removed range still listed here holds the text the file has now.
 */
export class ReadDedupe {
  private seen = new Map<
    string,
    {
      sha: string;
      iteration: number;
      toolCallId: string;
      range: LineRange | null;
    }
  >();
  private removed = new Map<string, string>();
  private removedRanges = new Map<string, LineRange[]>();

  apply(
    path: string,
    args: Record<string, unknown>,
    result: string,
    iteration: number,
    toolCallId: string,
  ): { text: string; restored: 'exact' | 'overlap' | null; deduped: boolean } {
    if (!path || result.startsWith('Error'))
      return { text: result, restored: null, deduped: false };
    const range = fileLineRange(result);
    const key = range
      ? `${path}|${range.from}-${range.to}`
      : `${path}|${String(args.offset ?? '')}|${String(args.limit ?? '')}`;
    const sha = sha256Text(result);
    const prior = this.seen.get(key);
    if (prior && prior.sha === sha) {
      return {
        text: `${UNCHANGED_PREFIX} since iteration ${prior.iteration}) ${path}: identical to the earlier read_file result above.`,
        restored: null,
        deduped: true,
      };
    }
    const exact = this.removed.get(key) === sha;
    this.removed.delete(key);
    const overlap = range !== null && this.takeRemoved(path, range);
    this.seen.set(key, { sha, iteration, toolCallId, range });
    return {
      text: result,
      restored: exact ? 'exact' : overlap ? 'overlap' : null,
      deduped: false,
    };
  }

  private takeRemoved(path: string, range: LineRange): boolean {
    const ranges = this.removedRanges.get(path);
    if (!ranges) return false;
    const kept: LineRange[] = [];
    let hit = false;
    for (const gone of ranges) {
      if (gone.to < range.from || gone.from > range.to) {
        kept.push(gone);
        continue;
      }
      hit = true;
      if (gone.from < range.from)
        kept.push({ from: gone.from, to: range.from - 1 });
      if (gone.to > range.to) kept.push({ from: range.to + 1, to: gone.to });
    }
    if (kept.length > 0) this.removedRanges.set(path, kept);
    else this.removedRanges.delete(path);
    return hit;
  }

  applySearch(
    toolName: string,
    args: Record<string, unknown>,
    result: string,
    iteration: number,
    toolCallId: string,
  ): string {
    if (result.startsWith('Error') || result.startsWith('Invalid'))
      return result;
    const key = `${SEARCH_KEY}${toolName}|${canonicalArgs(args)}`;
    const sha = sha256Text(result);
    const prior = this.seen.get(key);
    if (prior && prior.sha === sha) {
      return `${UNCHANGED_PREFIX} since iteration ${prior.iteration}) ${toolName}: identical to the earlier result above.`;
    }
    this.seen.set(key, { sha, iteration, toolCallId, range: null });
    return result;
  }

  forget(toolCallIds: Iterable<string>): void {
    const gone = new Set(toolCallIds);
    if (gone.size === 0) return;
    for (const [key, entry] of this.seen) {
      if (!gone.has(entry.toolCallId)) continue;
      this.seen.delete(key);
      if (key.startsWith(SEARCH_KEY)) continue;
      this.removed.set(key, entry.sha);
      if (entry.range) {
        const path = key.slice(0, key.lastIndexOf('|'));
        this.removedRanges.set(path, [
          ...(this.removedRanges.get(path) ?? []),
          entry.range,
        ]);
      }
    }
  }

  invalidatePath(path: string): void {
    const prefix = `${path.trim()}|`;
    for (const key of [...this.seen.keys()]) {
      if (key.startsWith(prefix) || key.startsWith(SEARCH_KEY))
        this.seen.delete(key);
    }
    for (const key of [...this.removed.keys()]) {
      if (key.startsWith(prefix)) this.removed.delete(key);
    }
    this.removedRanges.delete(path.trim());
  }

  clear(): void {
    this.seen.clear();
    this.removed.clear();
    this.removedRanges.clear();
  }
}

/** Re-reads of removed text are bounded per run: at most this many distinct files. */
export const REREAD_MAX_FILES = 5;
/** …and at most this share of the window, chars at `CHARS_PER_TOKEN`. */
export const REREAD_WINDOW_SHARE = 0.1;

/**
 * The run's re-read budget. A re-read of removed text (`ReadDedupe` restore:
 * the one definition) refills the window the evictions emptied, so it is
 * bounded: `REREAD_MAX_FILES` distinct files and `REREAD_WINDOW_SHARE` of the
 * window per run. Within the budget the re-read is a normal resident result;
 * past it the result is served once with the ephemeral note, and the next
 * free working-set pass cards it (reason `ephemeral`, sha recallable).
 * A restore by stored sha does not charge: it is the cheap restore path,
 * and the note names it.
 */
export class RereadBudget {
  private readonly maxChars: number;
  private readonly files = new Set<string>();
  private chars = 0;

  constructor(windowTokens: number) {
    this.maxChars = Math.floor(
      windowTokens * REREAD_WINDOW_SHARE * CHARS_PER_TOKEN,
    );
  }

  spend(path: string, chars: number): boolean {
    const withinFiles =
      this.files.has(path) || this.files.size < REREAD_MAX_FILES;
    if (!withinFiles || this.chars + chars > this.maxChars) return false;
    this.files.add(path);
    this.chars += chars;
    return true;
  }
}
