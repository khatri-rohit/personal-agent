/**
 * Per-model USD/1M token list prices for eval cost (not runtime token caps).
 * Missing models price as unknown, not free.
 */

export const MODEL_PRICES_SOURCE = { url: 'https://ollama.com/pricing', readOn: '2026-11-21' } as const;

export type ModelPrice = {
  input: number;
  cachedInput: number;
  output: number;
};

export const MODEL_PRICES: Readonly<Record<string, ModelPrice>> = {
  'deepseek-v4.1-flash': { input: 0.3, cachedInput: 0.006, output: 1.2 },
  'glm-5.2': { input: 1.4, cachedInput: 0.26, output: 4.4 },
  'glm-5.3': { input: 1.4, cachedInput: 0.26, output: 4.4 },
  'glm-5.3-flash': { input: 0.15, cachedInput: 0.03, output: 0.5 },
  'kimi-k2.6': { input: 0.95, cachedInput: 0.16, output: 4.0 },
  'kimi-k2.7-code': { input: 0.95, cachedInput: 0.19, output: 4.0 },
  'kimi-k3': { input: 3.0, cachedInput: 0.3, output: 15.0 },
  'kimi-k3.1-pro': { input: 2.0, cachedInput: 0.2, output: 10.0 },
};

export function modelPrice(model: string | undefined): ModelPrice | null {
  if (!model) return null;
  const base = model.trim().toLowerCase().split(':')[0] ?? '';
  return Object.hasOwn(MODEL_PRICES, base) ? MODEL_PRICES[base]! : null;
}

/** Mean model calls left in a run after a step (for reshape payback). */
export const CALLS_LEFT_IN_RUN = 9.5;

/** Break-even cached-token share for an optional prompt reshape. */
export function reshapePaybackShare(model: string | undefined): number {
  const price = modelPrice(model);
  if (!price) return DEFAULT_RESHAPE_PAYBACK_SHARE;
  if (price.cachedInput <= 0) return Number.POSITIVE_INFINITY;
  return Math.max(0, price.input / price.cachedInput - 1) / CALLS_LEFT_IN_RUN;
}

export const DEFAULT_RESHAPE_PAYBACK_SHARE = 0.5;

/** USD for one call, or null without price or reported cached tokens. */
export function callCostUsd(
  model: string | undefined,
  usage: { promptTokens: number; completionTokens: number; cachedTokens?: number },
): number | null {
  const price = modelPrice(model);
  if (!price || usage.cachedTokens === undefined) return null;
  const cached = Math.min(Math.max(0, usage.cachedTokens), usage.promptTokens);
  const uncached = Math.max(0, usage.promptTokens - cached);
  return (uncached * price.input + cached * price.cachedInput + Math.max(0, usage.completionTokens) * price.output) / 1e6;
}