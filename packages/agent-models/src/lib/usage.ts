/** What the agent used, added up for the Settings page: by day, and by account and model. */

import { runsInCloud } from './ollama-model';
import { isOpenCode, type ProviderId } from './provider';

/** Who bills the tokens. `computer`: the model ran on this one, and nobody does. */
export const USAGE_ACCOUNTS = ['ollama', 'opencode', 'computer'] as const;
export type UsageAccountId = (typeof USAGE_ACCOUNTS)[number];

/** Ollama on this computer passes its cloud models on to the Ollama account. */
export function usageAccount(provider: ProviderId, model: string): UsageAccountId {
  if (isOpenCode(provider)) return 'opencode';
  return runsInCloud(provider, model) ? 'ollama' : 'computer';
}

export const USAGE_PERIODS = ['7', '30', 'all'] as const;
export type UsagePeriod = (typeof USAGE_PERIODS)[number];

export type UsageAmounts = {
  promptTokens: number;
  completionTokens: number;
  /** Prompt tokens read from a cache, out of `cacheKnownTokens`: not every old run says. */
  cachedTokens: number;
  cacheKnownTokens: number;
  /** At list price, of the runs whose price is known. */
  listUsd: number;
  /** What the provider says it charged. Only OpenCode does. */
  chargedUsd?: number;
};

export type UsageModel = UsageAmounts & {
  model: string;
  runs: number;
  /** Runs without a known price: their tokens are counted, their cost is not. */
  unpricedRuns: number;
};

export type UsageAccount = {
  account: UsageAccountId;
  models: UsageModel[];
  /** Runs that came through Ollama on this computer. */
  viaLocalRuns: number;
};

export type UsageBar = { from: string; promptTokens: number; completionTokens: number };

export type UsageSummary = {
  period: UsagePeriod;
  runs: number;
  totals: UsageAmounts & { unpricedRuns: number };
  accounts: UsageAccount[];
  /** One bar per day, or per week over a long time. `from`: its first day, `YYYY-MM-DD`. */
  bars: UsageBar[];
  barDays: 1 | 7;
  /** Older runs are still being read: ask again for the rest. */
  filling: boolean;
};
