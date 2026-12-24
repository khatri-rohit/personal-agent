/**
 * Generates or updates thread titles after the first user message.
 */

import { getModelConfig, sideCallReasoningEffort } from '@agent/agent-core';
import { errorText, clampChatTitle, type ProviderId } from '@agent/agent-models';

import { smallCall } from '../models/small-call';
import type { ThreadStore } from '../threads/thread-store';

const SHORT = { maxTokens: 50, timeoutMs: 4_000 };
const THINKS_FIRST = { maxTokens: 1_500, timeoutMs: 30_000 };
const ALWAYS_THINKS = { maxTokens: 4_000, timeoutMs: 30_000 };

type TitleCall = typeof SHORT & { temperature?: number; reasoningEffort?: string };

async function titleCall(model: string, provider: ProviderId): Promise<TitleCall> {
  try {
    const config = await getModelConfig(model, provider);
    const temperature = config.fixedTemperature ? {} : { temperature: 0.5 };
    const reasoningEffort = sideCallReasoningEffort(config, 'off');
    const effort = reasoningEffort === undefined ? {} : { reasoningEffort };
    if (config.alwaysThinks) return { ...ALWAYS_THINKS, ...temperature, ...effort };
    const thinksFirst = config.thinking.supported && !config.thinking.values.includes(false);
    return { ...(thinksFirst ? THINKS_FIRST : SHORT), ...temperature, ...effort };
  } catch {
    return { ...SHORT, temperature: 0.5 };
  }
}

function seedThreadTitle(firstMessage: string): string {
  const trimmed = firstMessage.trim();
  if (!trimmed) return 'New Chat';
  return clampChatTitle(trimmed);
}

async function generateThreadTitle(
  home: string,
  threadId: string,
  firstMessage: string,
  model: string,
  provider: ProviderId,
): Promise<string> {
  const fallback = seedThreadTitle(firstMessage);
  const snippet = firstMessage.trim().slice(0, 1000);
  if (!snippet) return fallback;

  try {
    const { maxTokens, timeoutMs, temperature, reasoningEffort } = await titleCall(model, provider);
    const params = {
      model,
      max_tokens: maxTokens,
      ...(temperature !== undefined ? { temperature } : {}),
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
    const reply = await smallCall({ home, use: 'title', provider, threadId, params, timeoutMs });
    const raw = reply.trim();
    const cleaned = raw.replace(/^["']|["']$/g, '');
    return clampChatTitle(cleaned, fallback);
  } catch (error) {
    const message = errorText(error);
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
  provider: ProviderId,
): Promise<void> {
  const seed = seedThreadTitle(firstMessage);
  store.updateThread(threadId, { title: seed, model });
  return generateThreadTitle(store.home, threadId, firstMessage, model, provider).then((title) => {
    if (store.getThread(threadId)?.title === seed) {
      store.updateThread(threadId, { title });
    }
  });
}
