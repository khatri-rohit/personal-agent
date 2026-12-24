/**
 * Normalize provider usage fields into RunUsage-shaped numbers.
 */

import type { ReportedCost, TokenUsage } from '@agent/agent-models';

type UsageLike = {
  prompt_tokens?: number | null;
  completion_tokens?: number | null;
  total_tokens?: number | null;
  prompt_tokens_details?: { cached_tokens?: number | null } | null;
  prompt_cache_hit_tokens?: number | null;
  cache_read_input_tokens?: number | null;
  cached_tokens?: number | null;
  /** OpenCode: the dollars charged, and beside it the price and the tokens it billed. */
  cost?: number | null;
  opencode?: { list_cost?: number | null; tokens?: BilledTokens | null } | null;
};

type BilledTokens = Partial<Record<'input' | 'output' | 'cache_read' | 'cache_write_5m' | 'cache_write_1h', number | null>>;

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

/**
 * The tokens OpenCode billed. Its `input` leaves out the cache, ours has it in.
 * They are complete where the standard fields are not: some DeepSeek replies
 * have no cache count there.
 */
function billedTokens(tokens: BilledTokens | null | undefined): Pick<TokenUsage, 'promptTokens' | 'completionTokens' | 'cachedTokens'> | null {
  const input = finite(tokens?.input);
  const output = finite(tokens?.output);
  if (input === undefined || output === undefined) return null;
  const cachedTokens = finite(tokens?.cache_read) ?? 0;
  const written = (finite(tokens?.cache_write_5m) ?? 0) + (finite(tokens?.cache_write_1h) ?? 0);
  return { promptTokens: input + cachedTokens + written, completionTokens: output, cachedTokens };
}

function reportedCost(u: UsageLike): ReportedCost | undefined {
  const chargedUsd = finite(u.cost);
  if (chargedUsd === undefined || !u.opencode) return undefined;
  return { chargedUsd, listUsd: finite(u.opencode.list_cost) ?? chargedUsd };
}

export function parseTokenUsage(usage: unknown): TokenUsage | undefined {
  if (!usage || typeof usage !== 'object') return undefined;
  const u = usage as UsageLike;
  const promptTokens = finite(u.prompt_tokens);
  if (promptTokens === undefined) return undefined;
  const completionTokens = finite(u.completion_tokens) ?? 0;
  const totalTokens = finite(u.total_tokens);
  const cachedTokens = cachedTokensOf(u);
  const cost = reportedCost(u);
  return {
    promptTokens,
    completionTokens,
    ...(totalTokens !== undefined ? { totalTokens } : {}),
    ...(cachedTokens !== undefined ? { cachedTokens } : {}),
    ...billedTokens(u.opencode?.tokens),
    ...(cost ? { cost } : {}),
  };
}

export function rawUsage(usage: unknown): Record<string, unknown> | undefined {
  return usage && typeof usage === 'object' && !Array.isArray(usage)
    ? (usage as Record<string, unknown>)
    : undefined;
}
