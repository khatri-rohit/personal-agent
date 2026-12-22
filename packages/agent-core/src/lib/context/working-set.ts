/** Which tool results leave this run's prompt, and the order they leave in. */
import type { ChatCompletionMessageParam } from 'openai/resources/chat/completions';

import { CHARS_PER_TOKEN } from '@agent/agent-models';

import { estimatePromptTokens } from '../model/estimate-prompt-tokens';
import { parseToolArgs, type ToolTraits, type TraitsOf } from '../tools/traits';
import { editCard, isResident, MIN_EVICT_CHARS, workingSetCard } from './cards';
import { toolCallIndex, type ToolCallInfo } from './outcome-card';
import {
  chooseRemovals,
  type CacheTerms,
  type ReshapeCost,
} from './reshape-cost';
import type { PutBlob, RunPrompt } from './run-prompt';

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
  prompt: RunPrompt,
  view: WorkingSetView,
  putBlob: PutBlob,
  options: { freeOnly?: boolean; marks?: { high: number; low: number } } = {},
): Promise<EvictionResult | null> {
  const plan = planWorkingSet(prompt, view, options);
  return plan
    ? applyEvictions(prompt, plan.chosen, putBlob, plan.beforeTokens)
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
  prompt: RunPrompt,
  view: WorkingSetView,
  options: { freeOnly?: boolean; marks?: { high: number; low: number } } = {},
): { beforeTokens: number; chosen: PlannedEviction[] } | null {
  const { messages, runStart, budget, tools, traitsOf } = prompt;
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
    const args = info ? parseToolArgs(info.args) : {};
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
  prompt: RunPrompt,
  view: WorkingSetView,
  cache: CacheTerms,
): {
  apply: PlannedEviction[];
  held: boolean;
  cost: ReshapeCost;
  beforeTokens: number;
} | null {
  const plan = planWorkingSet(prompt, view, { freeOnly: true });
  if (!plan) return null;
  const required = plan.chosen.filter(
    (planned) => planned.reason === 'ephemeral',
  );
  const requiredFrom = Math.min(
    cache.rideFrom,
    ...required.map((planned) => planned.candidate.index),
  );
  const choice = chooseRemovals({
    messages: prompt.messages,
    removals: plan.chosen
      .filter((planned) => planned.reason !== 'ephemeral')
      .map((planned) => ({
        index: planned.candidate.index,
        freedTokens: planned.freedTokens,
        planned,
      })),
    ...cache,
    rideFrom: requiredFrom,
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
 * Apply planned removals to the plan's prompt (unchanged since
 * it was made): each full text goes to the blob store, its card takes its
 * place. Null when the list is empty.
 */
export async function applyEvictions(
  { messages, tools }: RunPrompt,
  chosen: readonly PlannedEviction[],
  putBlob: PutBlob,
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
