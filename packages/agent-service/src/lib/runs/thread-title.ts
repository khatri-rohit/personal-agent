import type { ChatCompletionCreateParamsNonStreaming } from 'openai/resources/chat/completions';

import { getClient, getOllamaModelConfig, resolveReasoningEffort } from '@agent/agent-core';
import { clampChatTitle, type OllamaEndpoint } from '@agent/agent-models';

import type { ThreadStore } from '../threads/thread-store';

/**
 * Bounds for the call. A model that cannot turn thinking off thinks first,
 * and its thinking counts against the tokens: with the short bound it would
 * leave no title. Never on the request path, so the longer wait costs nothing.
 */
const SHORT = { maxTokens: 50, timeoutMs: 4_000 };
const THINKS_FIRST = { maxTokens: 1_500, timeoutMs: 30_000 };

/** Thinking off where the model offers off; else its default, with room for it. */
async function titleCall(model: string, endpoint: OllamaEndpoint): Promise<typeof SHORT & { reasoningEffort?: string }> {
  try {
    const config = await getOllamaModelConfig(model, endpoint);
    if (!config.thinking.supported) return SHORT;
    if (!config.thinking.values.includes(false)) return THINKS_FIRST;
    const reasoningEffort = resolveReasoningEffort(config, false);
    return reasoningEffort === undefined ? SHORT : { ...SHORT, reasoningEffort };
  } catch {
    return SHORT;
  }
}

/** Fallback when the model call fails or the message is empty. */
function seedThreadTitle(firstMessage: string): string {
  const trimmed = firstMessage.trim();
  if (!trimmed) return 'New Chat';
  return clampChatTitle(trimmed);
}

/**
 * Short title from the thread's own model. Falls back to a clamped
 * first-message snippet when the call fails, times out, or returns nothing.
 */
async function generateThreadTitle(
  firstMessage: string,
  model: string,
  endpoint: OllamaEndpoint,
): Promise<string> {
  const fallback = seedThreadTitle(firstMessage);
  const snippet = firstMessage.trim().slice(0, 1000);
  if (!snippet) return fallback;

  try {
    const { maxTokens, timeoutMs, reasoningEffort } = await titleCall(model, endpoint);
    const params = {
      model,
      stream: false as const,
      max_tokens: maxTokens,
      temperature: 0.5,
      ...(reasoningEffort !== undefined ? { reasoning_effort: reasoningEffort } : {}),
      messages: [
        {
          role: 'system' as const,
          content:
            'Generate a concise chat title of 5 to 7 words that summarizes the topic. Reply with only the title — no quotes, no trailing punctuation.',
        },
        { role: 'user' as const, content: snippet },
      ],
    };
    // Ollama's reasoning_effort is wider than the SDK's enum — cast at the boundary.
    const response = await getClient(endpoint).chat.completions.create(
      params as ChatCompletionCreateParamsNonStreaming,
      { signal: AbortSignal.timeout(timeoutMs) },
    );

    const raw = response.choices[0]?.message?.content?.trim() ?? '';
    const cleaned = raw.replace(/^["']|["']$/g, '');
    return clampChatTitle(cleaned, fallback);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error('[title] generate failed:', message);
    return fallback;
  }
}

/**
 * First turn: write the seed title now, so POST /run returns at once, and the
 * model's title when it arrives, unless the thread was renamed or deleted in
 * the meantime. Resolves once the replacement is written (or the call failed
 * and the seed stands): the run's end awaits this, bounded, so the client's
 * settle-time refresh usually shows the final title.
 */
export function titleNewThread(
  store: ThreadStore,
  threadId: string,
  firstMessage: string,
  model: string,
  endpoint: OllamaEndpoint,
): Promise<void> {
  const seed = seedThreadTitle(firstMessage);
  store.updateThread(threadId, { title: seed, model });
  return generateThreadTitle(firstMessage, model, endpoint).then((title) => {
    if (store.getThread(threadId)?.title === seed) {
      store.updateThread(threadId, { title });
    }
  });
}
