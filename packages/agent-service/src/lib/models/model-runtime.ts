/**
 * Resolves model call options, context window size, and thinking levels per run.
 */

import {
  contextBudgetForWindow,
  resolveContextWindow,
  resolveReasoningEffort,
  type ContextBudget,
  type ContextWindowMode,
  type ContextWindowSource,
  type ProviderId,
  type ThinkingValue,
} from '@agent/agent-models';
import {
  getModelConfig,
  getServedContextLength,
  type ModelCallOptions,
} from '@agent/agent-core';

/** How to call a model in one conversation: its thinking effort, and what it does or does not take. */
export async function resolveCallOptions(call: {
  model: string;
  provider: ProviderId;
  /** The thread's id. */
  conversationId: string;
  thinking: unknown;
  temperature: number;
}): Promise<ModelCallOptions> {
  const { model, provider, conversationId, thinking, temperature } = call;
  const requested: ThinkingValue | undefined =
    typeof thinking === 'boolean' ||
    (typeof thinking === 'string' && thinking.length > 0)
      ? thinking
      : undefined;

  try {
    const config = await getModelConfig(model, provider);
    const reasoningEffort = resolveReasoningEffort(config, requested);
    return {
      provider,
      conversationId,
      ...(config.fixedTemperature ? {} : { temperature }),
      ...(config.reasoningField ? { reasoningField: config.reasoningField } : {}),
      ...(reasoningEffort !== undefined ? { reasoningEffort } : {}),
    };
  } catch {
    return { provider, conversationId, temperature };
  }
}

/**
 * Context budget for a model under a window mode: 260k by default (or the
 * model's size when smaller), the model's full size in `model` mode, 260k
 * when its provider does not say. On the local daemon the window is also capped by the
 * context the model is loaded with (/api/ps): chat goes through /v1, which
 * cannot request a size, so a longer prompt would be cut from the front.
 * A model that is not loaded yet reports nothing; the next run sees it.
 */
export async function resolveContextBudget(
  model: string,
  provider: ProviderId,
  mode?: ContextWindowMode,
): Promise<{
  budget: ContextBudget;
  source: ContextWindowSource;
  modelMax: number | null;
}> {
  let modelMax: number | null = null;
  try {
    const config = await getModelConfig(model, provider);
    modelMax = config.contextLength ?? null;
  } catch {}
  const servedMax =
    provider === 'local' ? await getServedContextLength(model, provider) : null;
  const window = resolveContextWindow({
    ...(mode ? { mode } : {}),
    modelMax,
    servedMax,
  });
  return {
    budget: contextBudgetForWindow(window.windowTokens),
    source: window.source,
    modelMax,
  };
}
