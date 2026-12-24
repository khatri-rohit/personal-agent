/** The conversation part of the prompt: ledger rows as chat messages, older tool results as stubs. */
import type {
  ChatCompletionMessageParam,
  ChatCompletionMessageToolCall,
} from 'openai/resources/chat/completions';

import {
  CHARS_PER_TOKEN,
  envelopeToChatMessage,
  describeUpload,
  fileMentions,
  imageAttachments,
  liveResultCapChars,
  threadMentions,
  uploads,
  type ContextBudget,
  type HarnessFlags,
  type LedgerEnvelope,
} from '@agent/agent-models';

import {
  isSkillBody,
  skillAlreadyLoadedNote,
  skillLoadFromArgs,
  type SkillLoad,
} from '../tools/load-skill';
import type { TraitsOf } from '../tools/traits';
import { MIN_EVICT_CHARS } from './cards';
import { ATTACHMENTS_CLOSE, ATTACHMENTS_OPEN } from './message-origin';
import type { ToolCallInfo } from './outcome-card';
import {
  capRecentToolContent,
  keepFromNthLast,
  stubbedUserText,
  stubToolContent,
} from './tool-stubs';

type LedgerTape = {
  /** Turns before the current one, oldest first. */
  earlier: ChatCompletionMessageParam[];
  /** The current turn: the newest user message and what followed it. */
  current: ChatCompletionMessageParam[];
  /** The ledger seq the current turn starts at. */
  currentSeq: number | undefined;
  stubbedToolResults: number;
};

/**
 * The live ledger rows as chat messages. Tool results of the newest turns
 * stay, up to the carry-over budget (newest first) and each within its cap;
 * older ones become stubs, old images a note, and the long arguments of
 * calls whose result is stubbed (or that changed a file) are cut. A skill's
 * instructions are never stubbed or capped, only told once.
 */
export function projectLedger(
  live: LedgerEnvelope[],
  options: { budget: ContextBudget; flags: HarnessFlags; traitsOf: TraitsOf },
): LedgerTape {
  const { budget, flags, traitsOf } = options;
  const turnStarts = live
    .filter((envelope) => envelope.record.role === 'user')
    .map((envelope) => envelope.seq);
  const currentSeq = turnStarts.at(-1);
  const keepToolsFrom = keepFromNthLast(
    turnStarts,
    budget.keepToolResultsForTurns,
  );
  const keepImagesFrom = keepFromNthLast(
    turnStarts,
    budget.keepAttachmentsForTurns,
  );
  const { calls, skillLoads } = indexCalls(live);

  const maxToolChars = budget.toolResultMaxTokens * CHARS_PER_TOKEN;
  const capOf = (toolCallId: string): number =>
    flags.carryWholeReads
      ? liveResultCapChars(calls.get(toolCallId)?.name, maxToolChars)
      : maxToolChars;
  const overCarryOver = pastCarryOver(live, {
    from: keepToolsFrom,
    room: budget.carryOverToolTokens * CHARS_PER_TOKEN,
    capOf,
    isSkill: (toolCallId) => skillLoads.has(toolCallId),
  });
  const isOld = (seq: number) => seq < keepToolsFrom || overCarryOver.has(seq);

  const oldCalls = new Set<string>();
  for (const { seq, record } of live) {
    if (record.role === 'tool' && isOld(seq)) oldCalls.add(record.tool_call_id);
  }
  const trimCall = (call: { id: string; name: string }) =>
    oldCalls.has(call.id) || traitsOf(call.name)?.effect === 'change';

  const shownSkills = new Set<string>();
  const skillText = (load: SkillLoad, content: string): string => {
    if (load.file || !isSkillBody(content)) return content;
    const key = load.name.toLowerCase();
    if (shownSkills.has(key)) return skillAlreadyLoadedNote(load.name);
    shownSkills.add(key);
    return content;
  };

  let stubbedToolResults = 0;
  const toolText = (
    envelope: LedgerEnvelope,
    toolCallId: string,
    content: string,
  ): string => {
    const load = skillLoads.get(toolCallId);
    if (load) return skillText(load, content);
    if (isOld(envelope.seq)) {
      stubbedToolResults++;
      return stubToolContent(
        envelope,
        calls.get(toolCallId),
        flags.outcomeCards,
      );
    }
    return capRecentToolContent(
      content,
      capOf(toolCallId),
      flags.carryWholeReads
        ? {
            lineBoundary: true,
            ...(envelope.contentBlob ? { blobSha: envelope.contentBlob } : {}),
          }
        : {},
    );
  };

  const earlier: ChatCompletionMessageParam[] = [];
  const current: ChatCompletionMessageParam[] = [];
  for (const envelope of live) {
    const { record, seq } = envelope;
    const inTurn = currentSeq !== undefined && seq >= currentSeq;
    const turn = inTurn ? current : earlier;
    switch (record.role) {
      case 'user':
        turn.push(userMessage(envelope, record.content, seq < keepImagesFrom));
        break;
      case 'assistant':
        turn.push({
          role: 'assistant',
          content: record.content,
          ...(record.tool_calls?.length
            ? {
                tool_calls: inTurn
                  ? record.tool_calls
                  : trimEarlierCallArguments(record.tool_calls, trimCall),
              }
            : {}),
        });
        break;
      case 'tool':
        turn.push({
          role: 'tool',
          tool_call_id: record.tool_call_id,
          content: toolText(envelope, record.tool_call_id, record.content),
        });
        break;
      case 'system':
        break; // the prompt's own system text is built fresh, never replayed
    }
  }
  return { earlier, current, currentSeq, stubbedToolResults };
}

function indexCalls(live: LedgerEnvelope[]): {
  calls: Map<string, ToolCallInfo>;
  skillLoads: Map<string, SkillLoad>;
} {
  const calls = new Map<string, ToolCallInfo>();
  const skillLoads = new Map<string, SkillLoad>();
  for (const { record } of live) {
    if (record.role !== 'assistant') continue;
    for (const call of record.tool_calls ?? []) {
      if (call.type !== 'function') continue;
      const { name, arguments: args } = call.function;
      calls.set(call.id, { name, args });
      if (name !== 'load_skill') continue;
      const load = skillLoadFromArgs(args);
      if (load) skillLoads.set(call.id, load);
    }
  }
  return { calls, skillLoads };
}

/** The seqs of kept-turn results that do not fit `room`: newest first, and nothing older fits after the first miss. */
function pastCarryOver(
  live: LedgerEnvelope[],
  options: {
    from: number;
    room: number;
    capOf: (toolCallId: string) => number;
    isSkill: (toolCallId: string) => boolean;
  },
): Set<number> {
  const past = new Set<number>();
  let left = options.room;
  for (let i = live.length - 1; i >= 0; i--) {
    const { record, seq } = live[i]!;
    if (record.role !== 'tool') continue;
    if (seq < options.from) break;
    if (options.isSkill(record.tool_call_id)) continue;
    const size = Math.min(
      record.content.length,
      options.capOf(record.tool_call_id),
    );
    if (size < MIN_EVICT_CHARS) continue;
    if (size <= left) left -= size;
    else {
      left = 0;
      past.add(seq);
    }
  }
  return past;
}

function userMessage(
  envelope: LedgerEnvelope,
  text: string,
  oldImages: boolean,
): ChatCompletionMessageParam {
  const images = imageAttachments(envelope.attachments).length;
  const content =
    oldImages && images > 0
      ? stubbedUserText(text, images)
      : envelopeToChatMessage(envelope)?.content;
  return {
    role: 'user',
    content: withLeadingText(content, referencesBlock(envelope)),
  } as ChatCompletionMessageParam;
}

function referencesBlock(envelope: LedgerEnvelope): string {
  const lines: string[] = [];
  for (const name of envelope.skills?.selected ?? [])
    lines.push(`- Skill: ${name}`);
  for (const mention of threadMentions(envelope.attachments)) {
    if (mention.threadId === envelope.threadId) continue;
    const source =
      mention.workspaceRoot ??
      (mention.kind === 'workspace' ? 'Workspace' : 'Home');
    lines.push(
      `- Thread: "${mention.title}" (thread_id ${mention.threadId}, ${source})`,
    );
  }
  for (const mention of fileMentions(envelope.attachments)) {
    lines.push(
      mention.type === 'folder'
        ? `- Folder: ${mention.path}`
        : `- File: ${mention.path}`,
    );
  }
  for (const file of uploads(envelope.attachments))
    lines.push(`- Attached file: ${describeUpload(file)}. Read it with read_attachment.`);
  if (lines.length === 0) return '';
  return [ATTACHMENTS_OPEN, ...lines, ATTACHMENTS_CLOSE].join('\n');
}

function withLeadingText(
  content: ChatCompletionMessageParam['content'],
  lead: string,
): ChatCompletionMessageParam['content'] {
  if (!lead) return content;
  if (typeof content === 'string')
    return content ? `${lead}\n\n${content}` : lead;
  return [
    { type: 'text', text: lead },
    ...(content ?? []),
  ] as ChatCompletionMessageParam['content'];
}

const EARLIER_ARG_VALUE_MAX_CHARS = 300;

function trimEarlierCallArguments(
  calls: ChatCompletionMessageToolCall[],
  trim: (call: { id: string; name: string }) => boolean,
): ChatCompletionMessageToolCall[] {
  return calls.map((call) => {
    if (
      call.type !== 'function' ||
      call.function.arguments.length <= EARLIER_ARG_VALUE_MAX_CHARS
    )
      return call;
    if (!trim({ id: call.id, name: call.function.name })) return call;
    let args: unknown;
    try {
      args = JSON.parse(call.function.arguments);
    } catch {
      return call;
    }
    if (!args || typeof args !== 'object' || Array.isArray(args)) return call;
    let cut = false;
    const shortened: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(
      args as Record<string, unknown>,
    )) {
      if (
        typeof value === 'string' &&
        value.length > EARLIER_ARG_VALUE_MAX_CHARS
      ) {
        shortened[key] =
          `${value.slice(0, EARLIER_ARG_VALUE_MAX_CHARS)}… (${value.length.toLocaleString('en-US')} chars, cut in this earlier turn; the workspace or the result holds the rest)`;
        cut = true;
      } else {
        shortened[key] = value;
      }
    }
    return cut
      ? {
          ...call,
          function: { ...call.function, arguments: JSON.stringify(shortened) },
        }
      : call;
  });
}
