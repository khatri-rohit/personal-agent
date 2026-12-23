/**
 * Defaults and merges for per-call model options.
 */

import type { ChatCompletionCreateParamsStreaming } from 'openai/resources/chat/completions';
import type { OllamaEndpoint } from '@agent/agent-models';

export type ModelCallOptions = {
  reasoningEffort?: string;
  signal?: AbortSignal;
  endpoint?: OllamaEndpoint;
  temperature?: number;
};

export type OllamaChatCompletionCreateParamsStreaming = Omit<
  ChatCompletionCreateParamsStreaming,
  'reasoning_effort'
> & {
  reasoning_effort?: string;
};
