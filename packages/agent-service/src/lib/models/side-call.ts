/** One small model call outside a run (a summary, a memory review): no tools, no stream. */
import type {
  ChatCompletionCreateParamsNonStreaming,
  ChatCompletionMessageParam,
} from 'openai/resources/chat/completions';

import {
  getClient,
  getOllamaModelConfig,
  sideCallReasoningEffort,
} from '@agent/agent-core';
import type {
  OllamaEndpoint,
  ResolvedModelSettings,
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
  endpoint: OllamaEndpoint;
  modelSettings: ResolvedModelSettings | undefined;
  messages: ChatCompletionMessageParam[];
  /** Upper bound on the reply, below the thinking level's own budget. */
  maxTokens?: number;
}): Promise<string> {
  const { endpoint, modelSettings } = input;
  const role = modelSettings?.roles.summary;
  const model = role && role.source !== 'default' ? role.model : input.runModel;
  const thinking = modelSettings?.thinking[input.use] ?? 'off';
  const reasoningEffort = await effortFor(model, endpoint, thinking);
  const budget = sideCallBudget(thinking);
  const completion = await getClient(endpoint).chat.completions.create(
    {
      model,
      messages: input.messages,
      max_tokens: Math.min(budget.maxTokens, input.maxTokens ?? Infinity),
      temperature: 0.2,
      ...(reasoningEffort !== undefined
        ? { reasoning_effort: reasoningEffort }
        : {}),
    } as ChatCompletionCreateParamsNonStreaming,
    { signal: AbortSignal.timeout(budget.timeoutMs) },
  );
  return completion.choices[0]?.message?.content ?? '';
}

async function effortFor(
  model: string,
  endpoint: OllamaEndpoint,
  thinking: SideCallThinking,
): Promise<string | undefined> {
  try {
    return sideCallReasoningEffort(
      await getOllamaModelConfig(model, endpoint),
      thinking,
    );
  } catch {
    return undefined;
  }
}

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
