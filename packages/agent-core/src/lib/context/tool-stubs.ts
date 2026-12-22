/** How old and oversized tool results shrink: at assembly from the ledger, and in the live prompt. */
import type { ChatCompletionMessageParam } from 'openai/resources/chat/completions';

import {
  CHARS_PER_TOKEN,
  DEFAULT_CONTEXT_BUDGET,
  DEFAULT_HARNESS_FLAGS,
  liveResultCapChars,
  type ContextBudget,
  type HarnessFlags,
  type LedgerEnvelope,
} from '@agent/agent-models';

import { hostListedWebUrls, keepMarked } from '../tools/web/trust';
import { stubWebSourceCard } from '../tools/web/source';
import { originOf } from './message-origin';
import { outcomeCard, toolCallIndex, type ToolCallInfo } from './outcome-card';

export function stubToolContent(
  envelope: LedgerEnvelope,
  info: ToolCallInfo | undefined,
  outcomeCards: boolean,
): string {
  if (envelope.record.role !== 'tool') return '';
  const card = stubWebSourceCard(
    envelope.record.content,
    envelope.record.tool_call_id,
  );
  if (card) return card;
  const listed = hostListedWebUrls(envelope.record.content);
  const urlTail =
    listed.length > 0
      ? `\n${listed.map((url) => `URL: ${url}`).join('\n')}`
      : '';
  if (outcomeCards) {
    return outcomeCard({
      toolCallId: envelope.record.tool_call_id,
      info,
      content: envelope.record.content,
      ...(envelope.contentBlob ? { blobSha: envelope.contentBlob } : {}),
      tail: urlTail,
    });
  }
  if (envelope.contentBlob) {
    return `(stub) tool ${envelope.record.tool_call_id} full result in blob sha256:${envelope.contentBlob}${urlTail}`;
  }
  const n = envelope.record.content.length;
  return `(stub) tool ${envelope.record.tool_call_id} omitted (${n} chars)${urlTail}`;
}

/**
 * Recent oversized tool rows keep a prefix (and host-listed URLs) so research
 * can continue. Silent "omitted" is only for old turns.
 */
export function capRecentToolContent(
  content: string,
  maxChars: number,
  options: { lineBoundary?: boolean; blobSha?: string } = {},
): string {
  if (content.length <= maxChars) return content;
  const listed = hostListedWebUrls(content);
  const listing =
    listed.length > 0
      ? `${listed.map((url) => `URL: ${url}`).join('\n')}\n\n`
      : '';
  const footer = options.blobSha
    ? `\n\n(live prompt capped at ${maxChars} chars of ${content.length}; full result: recall sha256:${options.blobSha})`
    : `\n\n(live prompt capped at ${maxChars} chars; full tool result remains in the ledger)`;
  const budget = maxChars - listing.length - footer.length;
  const cutAt = (text: string, room: number): number => {
    if (!options.lineBoundary) return room;
    const lineEnd = text.lastIndexOf('\n', room);
    return lineEnd >= room / 2 ? lineEnd : room;
  };
  if (budget < 256) {
    const end = options.lineBoundary
      ? cutAt(content, Math.max(0, maxChars - footer.length))
      : maxChars;
    return `${keepMarked(content.slice(0, end))}${footer}`;
  }
  return `${listing}${keepMarked(content.slice(0, cutAt(content, budget)))}${footer}`;
}

/** The marker the newest `keepTurns` turns start at; 0 when there are no more turns than that. */
export function keepFromNthLast(markers: number[], keepTurns: number): number {
  if (markers.length <= keepTurns) return 0;
  return markers[markers.length - keepTurns] ?? 0;
}

function stubbedImageNote(imageCount: number): string {
  const noun = imageCount === 1 ? 'attachment' : 'attachments';
  return `(stub) ${imageCount} image ${noun} omitted`;
}

export function stubbedUserText(text: string, imageCount: number): string {
  const note = stubbedImageNote(imageCount);
  const trimmed = text.trim();
  return trimmed ? `${trimmed}\n${note}` : note;
}

function imagePartCount(
  content: ChatCompletionMessageParam['content'],
): number {
  if (!Array.isArray(content)) return 0;
  return content.filter((part) => part.type === 'image_url').length;
}

/**
 * In-loop sibling of assembleContext stubbing. Mutates live Chat Completions
 * messages so a long tool turn does not keep every result at full size, and
 * so old vision parts drop the same way as assemble-time attachment stubs.
 * Ledger rows stay full; the next assembleContext pass stubs from seq.
 */
export function stubLiveToolResults(
  messages: ChatCompletionMessageParam[],
  budget: ContextBudget = DEFAULT_CONTEXT_BUDGET,
  liveFrom: number = messages.length,
  flags: HarnessFlags = DEFAULT_HARNESS_FLAGS,
  onStubbed?: (toolCallId: string) => void,
): number {
  const maxToolChars = budget.toolResultMaxTokens * CHARS_PER_TOKEN;
  let callInfo: Map<string, ToolCallInfo> | null = null;
  const userIndexes: number[] = [];
  for (let i = 0; i < Math.min(liveFrom, messages.length); i++) {
    if (originOf(messages[i]) === 'user') userIndexes.push(i);
  }
  const keepToolsFrom = keepFromNthLast(
    userIndexes,
    budget.keepToolResultsForTurns,
  );
  const keepImagesFrom = keepFromNthLast(
    userIndexes,
    budget.keepAttachmentsForTurns,
  );

  let stubbed = 0;
  for (let i = 0; i < messages.length; i++) {
    const message = messages[i];
    if (!message) continue;
    if (originOf(message) === 'user' && i < keepImagesFrom) {
      const n = imagePartCount(message.content);
      if (n === 0) continue;
      const content = message.content;
      const text =
        typeof content === 'string'
          ? content
          : Array.isArray(content)
            ? content
                .filter((part) => part.type === 'text')
                .map((part) => part.text ?? '')
                .join('\n')
            : '';
      messages[i] = { role: 'user', content: stubbedUserText(text, n) };
      continue;
    }
    if (message.role !== 'tool') continue;
    const content = typeof message.content === 'string' ? message.content : '';
    if (/^\((stub|evicted|skill card|unchanged)/.test(content)) continue;
    callInfo ??= toolCallIndex(messages);
    if (callInfo.get(message.tool_call_id)?.name === 'load_skill') continue;
    const old = i < keepToolsFrom;
    let cap = maxToolChars;
    if (!old && content.length > maxToolChars) {
      cap = liveResultCapChars(
        callInfo.get(message.tool_call_id)?.name,
        maxToolChars,
      );
    }
    const overCap = content.length > cap;
    if (!old && !overCap) continue;
    if (old) {
      const card = stubWebSourceCard(content, message.tool_call_id);
      let stub = card;
      if (!stub && flags.outcomeCards) {
        callInfo ??= toolCallIndex(messages);
        stub = outcomeCard({
          toolCallId: message.tool_call_id,
          info: callInfo.get(message.tool_call_id),
          content,
        });
      }
      messages[i] = {
        role: 'tool',
        tool_call_id: message.tool_call_id,
        content:
          stub ??
          `(stub) tool ${message.tool_call_id} omitted (${content.length} chars)`,
      };
    } else {
      messages[i] = {
        role: 'tool',
        tool_call_id: message.tool_call_id,
        content: capRecentToolContent(content, cap),
      };
    }
    onStubbed?.(message.tool_call_id);
    stubbed++;
  }
  return stubbed;
}
