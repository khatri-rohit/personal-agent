/** The recap: this run's older steps folded into one message, by lines or by a written summary. */
import type { ChatCompletionMessageParam } from 'openai/resources/chat/completions';

import type { SnapshotFile } from '@agent/agent-models';

import { estimatePromptTokens } from '../model/estimate-prompt-tokens';
import { clip } from '../shared/text';
import type { ToolTraits, TraitsOf } from '../tools/traits';
import { isResident, MIN_EVICT_CHARS } from './cards';
import { argsPreview, toolCallIndex, type ToolCallInfo } from './outcome-card';
import { reshapeCost, type CacheTerms, type ReshapeCost } from './reshape-cost';
import { restoredFilesSection } from './restore-files';
import type { PutBlob, RunPrompt } from './run-prompt';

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

function textOf(content: ChatCompletionMessageParam['content']): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((part) =>
      'text' in part && typeof part.text === 'string' ? part.text : '',
    )
    .join('\n');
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

/** Steps of the run a compaction folds: [start, cutEnd) in the message list. */
export type StepRange = { start: number; cutEnd: number };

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
  { messages, runStart, budget }: RunPrompt,
  prior: Recap | null,
): StepRange | null {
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
  { messages, runStart }: RunPrompt,
  { start, cutEnd }: StepRange,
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
  prompt: RunPrompt,
  { start, cutEnd }: StepRange,
  prior: Recap | null,
  host: { putBlob: PutBlob; stepOf: StepOf },
): Promise<RecapWrite> {
  return foldIntoRecap(prompt, start, [[start, cutEnd]], prior, host);
}

export type FoldOptions = {
  /** Steps with a record_finding call stay (the harness card is off). */
  keepFindingCalls?: boolean;
  /** The iteration a call ran in, for the recap's step numbers. */
  stepOf?: StepOf;
  /** Stores bodies the recap drops, so a recap line can name a sha. */
  putBlob?: PutBlob;
};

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
  prompt: RunPrompt,
  prior: Recap | null,
  options: FoldOptions & { requireSaving?: boolean } = {},
): Promise<InRunCompactionResult | null> {
  const { messages, runStart, budget, tools, traitsOf } = prompt;
  if (residueChars(messages, runStart) === 0) return null;
  const start = stepsStart(runStart, prior);
  const groupStarts: number[] = [];
  for (let i = start; i < messages.length; i++) {
    if (messages[i]?.role === 'assistant') groupStarts.push(i);
  }
  const removable =
    groupStarts.length - Math.max(1, budget.inRunKeepToolResults);
  const calls = toolCallIndex(messages);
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
    prompt,
    start,
    ranges,
    prior,
    options,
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
  prompt: RunPrompt,
  prior: Recap | null,
  options: FoldOptions,
  cache: CacheTerms,
): Promise<
  | {
      kind: 'apply';
      folded: InRunCompactionResult;
      after: ChatCompletionMessageParam[];
    }
  | { kind: 'hold'; cost: ReshapeCost }
  | null
> {
  const after = prompt.messages.slice();
  const folded = await foldResidue({ ...prompt, messages: after }, prior, {
    ...options,
    requireSaving: true,
  });
  if (!folded) return null;
  const cost = reshapeCost({ before: prompt.messages, after, ...cache });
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
  { messages, runStart, traitsOf }: RunPrompt,
  start: number,
  ranges: Array<[number, number]>,
  prior: Recap | null,
  { putBlob, stepOf }: { putBlob?: PutBlob; stepOf?: StepOf },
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
