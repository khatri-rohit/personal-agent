/** Heuristic token estimates when no tokenizer is available. */

import type { TokenUsage } from './run.js';

export const CHARS_PER_TOKEN = 4;

export const ESTIMATED_TOKENS_PER_IMAGE = 1000;

export function occupiedFromUsage(usage: TokenUsage): number {
  return usage.promptTokens;
}