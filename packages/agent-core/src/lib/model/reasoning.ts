/**
 * The reasoning text some models must get back with their own messages
 * (DeepSeek refuses a request with tools without it). It lives on the prompt's
 * assistant messages for the length of a run; the ledger does not keep it.
 */
import type { ChatCompletionAssistantMessageParam, ChatCompletionMessageParam } from 'openai/resources/chat/completions';

import type { ModelTurn } from './types';

const FIELD = 'reasoning_content';

type WithReasoning = { [FIELD]?: string };

/** What an assistant message of the prompt carries of its turn's reasoning; nothing for a model that does not need it back. */
export function keptReasoning(turn: Pick<ModelTurn, 'reasoning'>): WithReasoning {
  return turn.reasoning === undefined ? {} : { [FIELD]: turn.reasoning };
}

export function reasoningOf(message: ChatCompletionMessageParam): string | undefined {
  return message.role === 'assistant' ? (message as WithReasoning)[FIELD] : undefined;
}

/**
 * The messages as such a model takes them: every assistant message has the
 * field, empty where the reasoning is not known (an earlier run, a recap),
 * and has text, since some of its hosts refuse null.
 */
export function withReasoning(messages: ChatCompletionMessageParam[]): ChatCompletionMessageParam[] {
  return messages.map((message) =>
    message.role === 'assistant'
      ? ({ ...message, content: message.content ?? '', [FIELD]: reasoningOf(message) ?? '' } as ChatCompletionAssistantMessageParam)
      : message,
  );
}
