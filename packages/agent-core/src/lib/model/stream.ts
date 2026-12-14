/**
 * Streaming chat completion turn: deltas, tool calls, and usage from Ollama.
 */

import { randomUUID } from 'node:crypto';
import type {
  ChatCompletionCreateParamsStreaming,
  ChatCompletionMessageParam,
  ChatCompletionMessageToolCall,
} from 'openai/resources/chat/completions';

import type { PendingToolCall, TokenUsage } from '@agent/agent-models';

import { explainOllamaError, getClient } from './client';
import type {
  ModelCallOptions,
  OllamaChatCompletionCreateParamsStreaming,
} from './call-options';
import { parseTokenUsage, rawUsage } from './parse-usage';
import type { ModelTurn, OnTextDelta } from './types';
import type { ToolRegistry } from '../tools/types';

export type { OnTextDelta } from './types';

type AccumulatedToolCall = {
  id: string;
  type: 'function';
  functionName: string;
  arguments: string;
};


export async function streamModelTurn(
  model: string,
  messages: ChatCompletionMessageParam[],
  tools: ToolRegistry,
  onTextDelta?: OnTextDelta,
  options?: ModelCallOptions,
): Promise<ModelTurn> {
  const params: OllamaChatCompletionCreateParamsStreaming = {
    model,
    messages,
    tools: tools.definitions,
    stream: true,
    stream_options: { include_usage: true },
    ...(options?.temperature !== undefined
      ? { temperature: options.temperature }
      : {}),
    ...(options?.reasoningEffort !== undefined
      ? { reasoning_effort: options.reasoningEffort }
      : {}),
  };

  
  const endpoint = options?.endpoint ?? 'cloud';
  const stream = await getClient(endpoint)
    .chat.completions.create(
      params as ChatCompletionCreateParamsStreaming,
      options?.signal ? { signal: options.signal } : undefined,
    )
    .catch((error: unknown) => {
      throw explainOllamaError(error, endpoint);
    });

  let content = '';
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

  return {
    content,
    toolCalls: reconstructedToolCalls as PendingToolCall[],
    finishReason,
    ...(usage ? { usage } : {}),
    ...(providerUsage ? { providerUsage } : {}),
  };
}
