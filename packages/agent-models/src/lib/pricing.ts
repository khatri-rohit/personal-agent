/**
 * Ollama Cloud's list prices, USD per 1M tokens: its replies carry no price.
 * DeepSeek is priced at its peak rate. Missing models price as unknown, not free.
 */

import { cloudModelId } from './ollama-model';

export const MODEL_PRICES_SOURCE = { url: 'https://ollama.com/pricing', readOn: '2026-12-24' } as const;

export type ModelPrice = {
  input: number;
  cachedInput: number;
  output: number;
};

export const MODEL_PRICES: Readonly<Record<string, ModelPrice>> = {
  beam: { input: 0.125, cachedInput: 0.015, output: 0.4 },
  'deepseek-v4-pro': { input: 1.32, cachedInput: 0.044, output: 3.96 },
  'deepseek-v4.1-flash': { input: 0.3, cachedInput: 0.006, output: 1.2 },
  ergo: { input: 1.1, cachedInput: 0.033, output: 3.3 },
  gemma4: { input: 0.14, cachedInput: 0.05, output: 0.4 },
  'glm-5.2': { input: 1.4, cachedInput: 0.26, output: 4.4 },
  'glm-5.3': { input: 1.4, cachedInput: 0.26, output: 4.4 },
  'glm-5.3-flash': { input: 0.15, cachedInput: 0.03, output: 0.5 },
  'glm-5.4': { input: 1.4, cachedInput: 0.26, output: 4.4 },
  'gpt-oss:120b': { input: 0.15, cachedInput: 0.014, output: 0.6 },
  'gpt-oss:20b': { input: 0.07, cachedInput: 0.035, output: 0.3 },
  hy4: { input: 0.834, cachedInput: 0.042, output: 2.501 },
  'inkling-2-small': { input: 0.3, cachedInput: 0.03, output: 1.0 },
  'kimi-k2.6': { input: 0.95, cachedInput: 0.16, output: 4.0 },
  'kimi-k2.7-code': { input: 0.95, cachedInput: 0.19, output: 4.0 },
  'kimi-k3': { input: 3.0, cachedInput: 0.3, output: 15.0 },
  'kimi-k3.1-pro': { input: 2.0, cachedInput: 0.2, output: 10.0 },
  'mimo-v2.6-flash': { input: 0.14, cachedInput: 0.0028, output: 0.28 },
  'mimo-v2.6-pro': { input: 0.435, cachedInput: 0.0036, output: 0.87 },
  'minimax-m3': { input: 0.6, cachedInput: 0.12, output: 2.4 },
  'minimax-m3.1-flash': { input: 0.15, cachedInput: 0.015, output: 0.6 },
  'mistral-large-4': { input: 0.7, cachedInput: 0.07, output: 2.1 },
  'muse-spark-open': { input: 1.25, cachedInput: 0.15, output: 4.25 },
  'nemotron-3-super': { input: 0.015, cachedInput: 0.015, output: 0.6 },
  'nemotron-3-ultra': { input: 0.1, cachedInput: 0.1, output: 3.0 },
  'nemotron-3.5-super': { input: 0.19, cachedInput: 0.025, output: 0.63 },
};

/** Ollama's price of a model, by its full name or without its tag. */
export function modelPrice(model: string | undefined): ModelPrice | null {
  if (!model) return null;
  const id = cloudModelId(model.trim().toLowerCase());
  const name = [id, id.split(':')[0]!].find((each) => Object.hasOwn(MODEL_PRICES, each));
  return name === undefined ? null : MODEL_PRICES[name]!;
}

/** Mean model calls left in a run after a step (for reshape payback). */
export const CALLS_LEFT_IN_RUN = 9.5;

/** Break-even cached-token share for an optional prompt reshape. */
export function reshapePaybackShare(price: ModelPrice | null): number {
  if (!price) return DEFAULT_RESHAPE_PAYBACK_SHARE;
  if (price.cachedInput <= 0) return Number.POSITIVE_INFINITY;
  return Math.max(0, price.input / price.cachedInput - 1) / CALLS_LEFT_IN_RUN;
}

export const DEFAULT_RESHAPE_PAYBACK_SHARE = 0.5;

/** USD for one call at list price: what the provider reported, else Ollama's prices. Null when neither tells. */
export function callCostUsd(
  model: string | undefined,
  usage: { promptTokens: number; completionTokens: number; cachedTokens?: number; cost?: { listUsd: number } },
): number | null {
  if (usage.cost) return usage.cost.listUsd;
  const price = modelPrice(model);
  if (!price || usage.cachedTokens === undefined) return null;
  const cached = Math.min(Math.max(0, usage.cachedTokens), usage.promptTokens);
  const uncached = Math.max(0, usage.promptTokens - cached);
  return (uncached * price.input + cached * price.cachedInput + Math.max(0, usage.completionTokens) * price.output) / 1e6;
}