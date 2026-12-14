/**
 * Normalize provider usage fields into RunUsage-shaped numbers.
 */

import type { TokenUsage } from '@agent/agent-models';

type UsageLike = {
  prompt_tokens?: number | null;
  completion_tokens?: number | null;
  total_tokens?: number | null;
  prompt_tokens_details?: { cached_tokens?: number | null } | null;
  prompt_cache_hit_tokens?: number | null;
  cache_read_input_tokens?: number | null;
  cached_tokens?: number | null;
};

function finite(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}


function cachedTokensOf(u: UsageLike): number | undefined {
  return (
    finite(u.prompt_tokens_details?.cached_tokens) ??
    finite(u.prompt_cache_hit_tokens) ??
    finite(u.cache_read_input_tokens) ??
    finite(u.cached_tokens)
  );
}


export function parseTokenUsage(usage: unknown): TokenUsage | undefined {
  if (!usage || typeof usage !== 'object') return undefined;
  const u = usage as UsageLike;
  const promptTokens = finite(u.prompt_tokens);
  if (promptTokens === undefined) return undefined;
  const completionTokens = finite(u.completion_tokens) ?? 0;
  const totalTokens = finite(u.total_tokens);
  const cachedTokens = cachedTokensOf(u);
  return {
    promptTokens,
    completionTokens,
    ...(totalTokens !== undefined ? { totalTokens } : {}),
    ...(cachedTokens !== undefined ? { cachedTokens } : {}),
  };
}


export function rawUsage(usage: unknown): Record<string, unknown> | undefined {
  return usage && typeof usage === 'object' && !Array.isArray(usage)
    ? (usage as Record<string, unknown>)
    : undefined;
}
