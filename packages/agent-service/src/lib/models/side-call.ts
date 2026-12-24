/** One small model call outside a run (a summary, a memory review): no tools, no stream. */
import type {
  ChatCompletionCreateParamsNonStreaming,
  ChatCompletionMessageParam,
} from 'openai/resources/chat/completions';

import {
  getClient,
  getModelConfig,
  sideCallReasoningEffort,
} from '@agent/agent-core';
import type {
  ProviderId,
  SideCallSettings,
  SideCallThinking,
} from '@agent/agent-models';

/**
 * Ask the summary model, or the run's own model when none is chosen, with
 * the thinking level the settings give this use. Returns the reply's text;
 * throws when the call fails or takes too long.
 */
export async function askSummaryModel(input: {
  use: 'summary' | 'learningReview';
  runModel: string;
  provider: ProviderId;
  threadId: string;
  modelSettings: SideCallSettings | undefined;
  messages: ChatCompletionMessageParam[];
  /** Upper bound on the reply, below the thinking level's own budget. */
  maxTokens?: number;
}): Promise<string> {
  const { provider, modelSettings } = input;
  const model = modelSettings?.summaryModel ?? input.runModel;
  const thinking = modelSettings?.thinking[input.use] ?? 'off';
  const config = await getModelConfig(model, provider).catch(() => null);
  const reasoningEffort = config ? sideCallReasoningEffort(config, thinking) : undefined;
  const budget = config?.alwaysThinks ? ALWAYS_THINKS_BUDGET : sideCallBudget(thinking);
  const completion = await getClient(provider, input.threadId).chat.completions.create(
    {
      model,
      messages: input.messages,
      max_tokens: Math.min(budget.maxTokens, input.maxTokens ?? Infinity),
      ...(config?.fixedTemperature ? {} : { temperature: 0.2 }),
      ...(reasoningEffort !== undefined
        ? { reasoning_effort: reasoningEffort }
        : {}),
    } as ChatCompletionCreateParamsNonStreaming,
    { signal: AbortSignal.timeout(budget.timeoutMs) },
  );
  return completion.choices[0]?.message?.content ?? '';
}

/** Its thinking comes first and counts as output, so the reply needs room after it. Only what is used is paid for. */
const ALWAYS_THINKS_BUDGET = { maxTokens: 8_000, timeoutMs: 60_000 };

/**
 * Side-call budget for a thinking preference. Thinking tokens eat max_tokens,
 * so the cap rises with the preference and the timeout scales with it.
 */
function sideCallBudget(thinking: SideCallThinking): {
  maxTokens: number;
  timeoutMs: number;
} {
  switch (thinking) {
    case 'off':
      return { maxTokens: 1_500, timeoutMs: 20_000 };
    case 'low':
      return { maxTokens: 2_000, timeoutMs: 20_000 };
    case 'medium':
      return { maxTokens: 2_500, timeoutMs: 30_000 };
    case 'high':
      return { maxTokens: 3_500, timeoutMs: 45_000 };
  }
}
