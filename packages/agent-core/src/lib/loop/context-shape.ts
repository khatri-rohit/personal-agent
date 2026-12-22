/** Phase-0 measurement of prompt composition and cache-stable prefix per model call. */
import { createHash } from 'node:crypto';

import type { ChatCompletionMessageParam } from 'openai/resources/chat/completions';

import { CHARS_PER_TOKEN } from '@agent/agent-models';

import { CARD_PREFIX } from '../context/cards';
import { originOf } from '../context/message-origin';
import type { RunState } from './run-state';
import { traceStep } from './trace-step';

export type ContextShape = {
  messages: number;
  promptTokens: number;
  residentToolTokens: number;
  residueTokens: number;
  prefixStableMessages: number;
  prefixStableTokens: number;
  cardTokens: number;
};

function text(content: ChatCompletionMessageParam['content']): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .map((part) =>
      'text' in part && typeof part.text === 'string' ? part.text : '',
    )
    .join('');
}

function callArgs(message: ChatCompletionMessageParam): string {
  if (message.role !== 'assistant' || !message.tool_calls) return '';
  return message.tool_calls
    .map((call) =>
      'function' in call
        ? `${call.function.name}${call.function.arguments}`
        : '',
    )
    .join('');
}

function messageKey(message: ChatCompletionMessageParam): string {
  return createHash('sha1')
    .update(
      `${message.role}\u0000${text(message.content)}\u0000${callArgs(message)}`,
    )
    .digest('base64');
}

const tokens = (chars: number) => Math.ceil(chars / CHARS_PER_TOKEN);

/**
 * What one model call is made of (phase-0 measurement; changes nothing).
 * Resident: this run's tool results still in full. Residue: what can no
 * longer leave the prompt (cards of removed results, plus the argument
 * text of this run's earlier tool calls). Prefix stability: leading
 * messages identical to the previous call's, the part a cache can reuse,
 * and their tokens (what a break re-bills is the previous call's prompt
 * minus its card, less this call's stable tokens).
 * Returns the message keys for the next call's comparison.
 */
export function measureContextShape(
  sent: ChatCompletionMessageParam[],
  runStart: number,
  previousKeys: readonly string[],
): { shape: ContextShape; keys: string[] } {
  let total = 0;
  let resident = 0;
  let residue = 0;
  const keys: string[] = [];
  const chars: number[] = [];
  sent.forEach((message, index) => {
    const body = text(message.content);
    const args = callArgs(message);
    total += body.length + args.length;
    chars.push(body.length + args.length);
    keys.push(messageKey(message));
    if (index < runStart) return;
    if (message.role === 'tool') {
      if (body.startsWith(CARD_PREFIX)) residue += body.length;
      else resident += body.length;
    } else if (args) {
      residue += args.length;
    }
  });
  const last = sent[sent.length - 1];
  const card = originOf(last) === 'card' ? text(last!.content).length : 0;
  let stable = 0;
  while (
    stable < keys.length &&
    stable < previousKeys.length &&
    keys[stable] === previousKeys[stable]
  ) {
    stable += 1;
  }
  return {
    shape: {
      messages: sent.length,
      promptTokens: tokens(total),
      residentToolTokens: tokens(resident),
      residueTokens: tokens(residue),
      prefixStableMessages: stable,
      prefixStableTokens: tokens(
        chars.slice(0, stable).reduce((sum, n) => sum + n, 0),
      ),
      cardTokens: tokens(card),
    },
    keys,
  };
}

/** Trace what this call sends, and keep its keys for the next call. */
export function traceContextShape(
  s: RunState,
  sent: ChatCompletionMessageParam[],
): void {
  const { shape, keys } = measureContextShape(
    sent,
    s.prompt.runStart,
    s.promptKeys,
  );
  s.promptKeys = keys;
  traceStep(s, { type: 'context_shape', ...shape });
}
