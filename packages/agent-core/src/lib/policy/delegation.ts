/**
 * Delegation overlap checks and usage deltas for sibling sub-agents.
 */

import { addCost, addKnown, type SubagentThoroughness, type UsageTotals } from '@agent/agent-models';

export function earnedThoroughness(
  requested: SubagentThoroughness | undefined,
  profileDefault: SubagentThoroughness | undefined,
  resuming: boolean,
): { thoroughness: SubagentThoroughness | undefined; capped: boolean } {
  const wanted = requested ?? profileDefault;
  if (wanted === 'thorough' && !resuming) return { thoroughness: 'medium', capped: true };
  return { thoroughness: wanted, capped: false };
}

export function normalizeScopePaths(paths: readonly string[] | undefined): string[] {
  return (paths ?? [])
    .map((entry) => entry.trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, ''))
    .filter((entry) => entry.length > 0 && entry !== '.');
}

export function overlappingPath(next: readonly string[], running: readonly string[]): string | null {
  for (const a of next) {
    for (const b of running) {
      if (a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`)) return a;
    }
  }
  return null;
}

export function usageDelta(total: UsageTotals, charged: UsageTotals): UsageTotals {
  const cost = addCost(total.cost, charged.cost && { chargedUsd: -charged.cost.chargedUsd, listUsd: -charged.cost.listUsd });
  const cachedTokens = addKnown(total.cachedTokens, charged.cachedTokens && -charged.cachedTokens);
  return {
    promptTokens: Math.max(0, total.promptTokens - charged.promptTokens),
    completionTokens: Math.max(0, total.completionTokens - charged.completionTokens),
    calls: Math.max(0, total.calls - charged.calls),
    estimatedCalls: Math.max(0, total.estimatedCalls - charged.estimatedCalls),
    ...(cachedTokens !== undefined ? { cachedTokens } : {}),
    ...(cost ? { cost } : {}),
  };
}
