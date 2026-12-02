import type { ChatCompletionMessageParam } from 'openai/resources/chat/completions';

import { estimatePromptTokens } from '../model/estimate-prompt-tokens';

/**
 * What a prompt reshape costs against what it saves. Pure: no trace, no
 * run state; the residency pass decides with it and applies the result.
 *
 * The provider caches the prompt's prefix. A rewrite at message i re-bills
 * every token after i once, at the uncached price; what it frees is saved
 * on every later call at the cached price. With cached input about 5×
 * cheaper (agent-models pricing) and about nine calls left in a run, the
 * break-even saving is about half of what the rewrite breaks. A reshape
 * that rides along a break already made at the same step breaks nothing
 * new, so it always pays.
 */
export const RESHAPE_PAYBACK_SHARE = 0.5;

/**
 * First index where `after` differs from `before` (by message identity:
 * every reshape replaces or splices whole messages), or null when the two
 * are the same prompt. An append is not a change of the prefix: when one
 * is a prefix of the other, the shorter length is the answer only if
 * `after` is shorter (something was removed at the end).
 */
export function firstChangedIndex(
  before: readonly ChatCompletionMessageParam[],
  after: readonly ChatCompletionMessageParam[],
): number | null {
  const shared = Math.min(before.length, after.length);
  for (let i = 0; i < shared; i++) {
    if (before[i] !== after[i]) return i;
  }
  return after.length < before.length ? after.length : null;
}

export type ReshapeCost = {
  /** Prompt tokens the reshape removes. */
  freedTokens: number;
  /** Cached tokens it re-bills that no other reshape at this step already re-bills. */
  brokenTokens: number;
  pays: boolean;
};

/**
 * Whether turning `before` into `after` pays for the cache it breaks.
 * `rideFrom`: the index where another reshape at this step already breaks
 * the prefix (`before.length` when none does); tokens after it are re-billed
 * anyway, so they are not charged to this reshape.
 */
export function reshapeCost(input: {
  before: readonly ChatCompletionMessageParam[];
  after: readonly ChatCompletionMessageParam[];
  rideFrom: number;
}): ReshapeCost {
  const { before, after, rideFrom } = input;
  const changed = firstChangedIndex(before, after);
  if (changed === null) return { freedTokens: 0, brokenTokens: 0, pays: false };
  const freedTokens = Math.max(
    0,
    estimatePromptTokens([...before]) - estimatePromptTokens([...after]),
  );
  const brokenTokens = changed < rideFrom ? estimatePromptTokens(before.slice(changed, rideFrom)) : 0;
  const pays = freedTokens > 0 && freedTokens >= brokenTokens * RESHAPE_PAYBACK_SHARE;
  return { freedTokens, brokenTokens, pays };
}
