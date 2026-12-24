/**
 * Defaults and merges for per-call model options.
 */

import type { ChatCompletionCreateParamsStreaming } from 'openai/resources/chat/completions';
import type { ModelConfig, ProviderId } from '@agent/agent-models';

export type ModelCallOptions = {
  reasoningEffort?: string;
  signal?: AbortSignal;
  provider?: ProviderId;
  /** The thread the call belongs to. OpenCode needs it. */
  conversationId?: string;
  temperature?: number;
  /** The model's reasoning is kept, and sent back in this field. */
  reasoningField?: ModelConfig['reasoningField'];
};

export type OllamaChatCompletionCreateParamsStreaming = Omit<
  ChatCompletionCreateParamsStreaming,
  'reasoning_effort'
> & {
  reasoning_effort?: string;
};
