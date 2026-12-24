/**
 * Streaming chat completion turn: deltas, tool calls, usage and, where the model needs it back, reasoning.
 */

import { randomUUID } from 'node:crypto';
import type {
  ChatCompletionCreateParamsStreaming,
  ChatCompletionMessageParam,
  ChatCompletionMessageToolCall,
  ChatCompletionTool,
} from 'openai/resources/chat/completions';

import { isOpenCode, PROVIDER_NAMES, type PendingToolCall, type TokenUsage } from '@agent/agent-models';

import { explainModelError, getClient } from './client';
import type {
  ModelCallOptions,
  OllamaChatCompletionCreateParamsStreaming,
} from './call-options';
import { parseTokenUsage, rawUsage } from './parse-usage';
import { withReasoning } from './reasoning';
import type { ModelTurn, OnTextDelta } from './types';

export type { OnTextDelta } from './types';

type AccumulatedToolCall = {
  id: string;
  type: 'function';
  functionName: string;
  arguments: string;
};

/**
 * OpenCode sometimes ends a stream without a finish reason, or answers with
 * nothing at all, or stops at a filter before the model read a word. None is
 * the model's answer; the same request usually works the next time.
 */
function brokeOff(turn: { content: string; finishReason: string | null; toolCalls: number; usage?: TokenUsage }): boolean {
  if (turn.finishReason === null) return true;
  return turn.finishReason === 'content_filter' && !turn.content && turn.toolCalls === 0 && !turn.usage?.promptTokens;
}

export async function streamModelTurn(
  model: string,
  messages: ChatCompletionMessageParam[],
  tools: { definitions: ChatCompletionTool[] },
  onTextDelta?: OnTextDelta,
  options?: ModelCallOptions,
): Promise<ModelTurn> {
  const provider = options?.provider ?? 'cloud';
  const reasoningField = options?.reasoningField;
  const params: OllamaChatCompletionCreateParamsStreaming = {
    model,
    messages: reasoningField ? withReasoning(messages) : messages,
    // Some of OpenCode's hosts refuse an empty list.
    ...(tools.definitions.length > 0 || !isOpenCode(provider) ? { tools: tools.definitions } : {}),
    stream: true,
    stream_options: { include_usage: true },
    ...(options?.temperature !== undefined
      ? { temperature: options.temperature }
      : {}),
    ...(options?.reasoningEffort !== undefined
      ? { reasoning_effort: options.reasoningEffort }
      : {}),
  };

  const stream = await getClient(provider, options?.conversationId ?? '')
    .chat.completions.create(
      params as ChatCompletionCreateParamsStreaming,
      options?.signal ? { signal: options.signal } : undefined,
    )
    .catch((error: unknown) => {
      throw explainModelError(error, provider);
    });

  let content = '';
  let reasoning = '';
  let finishReason: string | null = null;
  let usage: TokenUsage | undefined;
  let providerUsage: Record<string, unknown> | undefined;
  const toolCalls = new Map<number, AccumulatedToolCall>();

  for await (const chunk of stream) {
    if (options?.signal?.aborted) {
      throw options.signal.reason instanceof Error
        ? options.signal.reason
        : new Error('Run cancelled');
    }

    const chunkUsage = parseTokenUsage(chunk.usage);
    if (chunkUsage) {
      usage = chunkUsage;
      providerUsage = rawUsage(chunk.usage);
    }

    const choice = chunk.choices?.[0];
    if (!choice) {
      continue;
    }

    const delta = choice.delta;

    if (reasoningField) {
      const text = (delta as Record<string, unknown> | undefined)?.[reasoningField];
      if (typeof text === 'string') reasoning += text;
    }

    if (delta?.content) {
      content += delta.content;
      onTextDelta?.(delta.content);
    }

    if (delta?.tool_calls) {
      for (const tc of delta.tool_calls) {
        const index = tc.index;

        let existing = toolCalls.get(index);

        if (!existing) {
          existing = {
            id: tc.id || randomUUID(),
            type: 'function',
            functionName: tc.function?.name ?? '',
            arguments: tc.function?.arguments ?? '',
          };
          toolCalls.set(index, existing);
          continue;
        }

        if (tc.id) {
          existing.id = tc.id;
        }
        if (tc.function?.name) {
          existing.functionName += tc.function.name;
        }
        if (tc.function?.arguments) {
          existing.arguments += tc.function.arguments;
        }
      }
    }

    if (choice.finish_reason) {
      finishReason = choice.finish_reason;
    }
  }

  const reconstructedToolCalls: ChatCompletionMessageToolCall[] = [];

  for (const acc of toolCalls.values()) {
    reconstructedToolCalls.push({
      id: acc.id,
      type: 'function',
      function: {
        name: acc.functionName,
        arguments: acc.arguments,
      },
    });
  }

  if (isOpenCode(provider) && brokeOff({ content, finishReason, toolCalls: toolCalls.size, usage }))
    throw new Error(`${PROVIDER_NAMES[provider]} ended its reply early (premature close). Send again, or pick another model.`);

  return {
    content,
    toolCalls: reconstructedToolCalls as PendingToolCall[],
    ...(reasoningField ? { reasoning } : {}),
    finishReason,
    ...(usage ? { usage } : {}),
    ...(providerUsage ? { providerUsage } : {}),
  };
}
