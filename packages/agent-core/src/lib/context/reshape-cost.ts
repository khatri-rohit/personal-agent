import type { ChatCompletionMessageParam } from 'openai/resources/chat/completions';

import { estimatePromptTokens } from '../model/estimate-prompt-tokens';

/**
 * What a prompt reshape costs against what it saves. Pure: no trace, no
 * run state; the residency pass decides with it and applies the result.
 *
 * The provider caches the prompt's prefix: what the last call sent
 * (`cachedThrough` messages). A rewrite at message i re-bills the cached
 * tokens after i once, at the uncached price; messages appended since the
 * last call were never cached, so a rewrite does not charge them. What a
 * reshape frees is saved on every later call at the cached price. The
 * break-even share of freed to broken tokens follows from the run model's
 * prices and the calls a run has left (`reshapePaybackShare` in
 * agent-models: about 0.47 for GLM 5.x, 5.2 for DeepSeek flash); callers
 * pass it as `share`. A reshape that rides along a break already made at
 * the same step breaks nothing new, so it always pays.
 */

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

/** Where this step's prefix is already lost: the earlier of another reshape's break and the end of the cached prompt. */
function lostFrom(rideFrom: number, cachedThrough: number): number {
  return Math.min(rideFrom, cachedThrough);
}

function pays(freedTokens: number, brokenTokens: number, share: number): boolean {
  return freedTokens > 0 && (brokenTokens === 0 || freedTokens >= brokenTokens * share);
}

/**
 * Whether turning `before` into `after` pays for the cache it breaks.
 * `rideFrom`: the index where another reshape at this step already breaks
 * the prefix (`before.length` when none does). `cachedThrough`: how many
 * messages the last model call sent (the cached prefix). Tokens from the
 * earlier of the two on are re-billed or uncached anyway, so they are not
 * charged to this reshape. `share`: the break-even share (`reshapePaybackShare`).
 */
export function reshapeCost(input: {
  before: readonly ChatCompletionMessageParam[];
  after: readonly ChatCompletionMessageParam[];
  rideFrom: number;
  cachedThrough: number;
  share: number;
}): ReshapeCost {
  const { before, after } = input;
  const changed = firstChangedIndex(before, after);
  if (changed === null) return { freedTokens: 0, brokenTokens: 0, pays: false };
  const freedTokens = Math.max(0, estimatePromptTokens([...before]) - estimatePromptTokens([...after]));
  const lost = lostFrom(input.rideFrom, input.cachedThrough);
  const brokenTokens = changed < lost ? estimatePromptTokens(before.slice(changed, lost)) : 0;
  return { freedTokens, brokenTokens, pays: pays(freedTokens, brokenTokens, input.share) };
}

/** An optional removal at one message: where it is and about what it frees. */
export type RemovalOption = { index: number; freedTokens: number };

/**
 * Which optional removals to make, each judged by where it breaks the
 * prefix instead of all or nothing. Removals at or past the lost point
 * (`rideFrom`, `cachedThrough`) are free and always made. Breaking earlier,
 * at removal i, makes every removal after i free too, so each cut is
 * judged as a whole: it frees all removals from i on and re-bills the
 * cached tokens from i to the lost point. Of the cuts that pay, the one
 * with the largest net saving (freed − share × broken) is taken; when none
 * pays, only the free removals are made and `held` names the rest, with
 * the cost of the cheapest cut for the trace.
 */
export function chooseRemovals<T extends RemovalOption>(input: {
  messages: readonly ChatCompletionMessageParam[];
  removals: readonly T[];
  rideFrom: number;
  cachedThrough: number;
  share: number;
}): { made: T[]; held: T[]; cost: ReshapeCost } {
  const { share } = input;
  const lost = lostFrom(input.rideFrom, input.cachedThrough);
  const free = input.removals.filter((removal) => removal.index >= lost);
  const costly = input.removals.filter((removal) => removal.index < lost).sort((a, b) => a.index - b.index);
  const freeTokens = free.reduce((sum, removal) => sum + removal.freedTokens, 0);
  if (costly.length === 0) {
    return { made: [...free], held: [], cost: { freedTokens: freeTokens, brokenTokens: 0, pays: freeTokens > 0 } };
  }

  // Each cut, newest first: what it frees (every removal from it on) and the
  // cached tokens it re-bills (from it to the lost point).
  const cuts: Array<{ at: number; cost: ReshapeCost }> = [];
  let freedFrom = freeTokens;
  let brokenFrom = 0;
  let spanEnd = lost;
  for (let at = costly.length - 1; at >= 0; at--) {
    const removal = costly[at];
    if (!removal) continue;
    freedFrom += removal.freedTokens;
    brokenFrom += estimatePromptTokens(input.messages.slice(removal.index, spanEnd));
    spanEnd = removal.index;
    cuts.push({ at, cost: { freedTokens: freedFrom, brokenTokens: brokenFrom, pays: pays(freedFrom, brokenFrom, share) } });
  }
  const net = (cost: ReshapeCost) => cost.freedTokens - cost.brokenTokens * share;
  const best = cuts
    .filter((cut) => cut.cost.pays)
    .reduce<(typeof cuts)[number] | null>((top, cut) => (!top || net(cut.cost) > net(top.cost) ? cut : top), null);
  if (!best) {
    const cheapest = cuts[0]?.cost ?? { freedTokens: freeTokens, brokenTokens: 0, pays: false };
    return { made: [...free], held: costly, cost: cheapest };
  }
  return { made: [...costly.slice(best.at), ...free], held: costly.slice(0, best.at), cost: best.cost };
}
