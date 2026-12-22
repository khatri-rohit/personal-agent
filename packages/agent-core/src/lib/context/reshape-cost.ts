/** Cache-break cost model for choosing which tool results to evict. */
import type { ChatCompletionMessageParam } from 'openai/resources/chat/completions';

import { estimatePromptTokens } from '../model/estimate-prompt-tokens';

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

/** What a reshape is weighed against. */
export type CacheTerms = {
  /** Where this step already breaks the prefix (the list's length when it does not). */
  rideFrom: number;
  /** How many messages the last model call sent: the cached prefix. */
  cachedThrough: number;
  /** The break-even share (`reshapePaybackShare`). */
  share: number;
};

export type ReshapeCost = {
  freedTokens: number;
  brokenTokens: number;
  pays: boolean;
};

function lostFrom(rideFrom: number, cachedThrough: number): number {
  return Math.min(rideFrom, cachedThrough);
}

function pays(
  freedTokens: number,
  brokenTokens: number,
  share: number,
): boolean {
  return (
    freedTokens > 0 &&
    (brokenTokens === 0 || freedTokens >= brokenTokens * share)
  );
}

/**
 * Whether turning `before` into `after` pays for the cache it breaks.
 * Tokens from `rideFrom` or `cachedThrough` on (the earlier of the two) are
 * re-billed or uncached anyway, so they are not charged to this reshape.
 */
export function reshapeCost(
  input: CacheTerms & {
    before: readonly ChatCompletionMessageParam[];
    after: readonly ChatCompletionMessageParam[];
  },
): ReshapeCost {
  const { before, after } = input;
  const changed = firstChangedIndex(before, after);
  if (changed === null) return { freedTokens: 0, brokenTokens: 0, pays: false };
  const freedTokens = Math.max(
    0,
    estimatePromptTokens([...before]) - estimatePromptTokens([...after]),
  );
  const lost = lostFrom(input.rideFrom, input.cachedThrough);
  const brokenTokens =
    changed < lost ? estimatePromptTokens(before.slice(changed, lost)) : 0;
  return {
    freedTokens,
    brokenTokens,
    pays: pays(freedTokens, brokenTokens, input.share),
  };
}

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
export function chooseRemovals<T extends RemovalOption>(
  input: CacheTerms & {
    messages: readonly ChatCompletionMessageParam[];
    removals: readonly T[];
  },
): { made: T[]; held: T[]; cost: ReshapeCost } {
  const { share } = input;
  const lost = lostFrom(input.rideFrom, input.cachedThrough);
  const free = input.removals.filter((removal) => removal.index >= lost);
  const costly = input.removals
    .filter((removal) => removal.index < lost)
    .sort((a, b) => a.index - b.index);
  const freeTokens = free.reduce(
    (sum, removal) => sum + removal.freedTokens,
    0,
  );
  if (costly.length === 0) {
    return {
      made: [...free],
      held: [],
      cost: { freedTokens: freeTokens, brokenTokens: 0, pays: freeTokens > 0 },
    };
  }

  const cuts: Array<{ at: number; cost: ReshapeCost }> = [];
  let freedFrom = freeTokens;
  let brokenFrom = 0;
  let spanEnd = lost;
  for (let at = costly.length - 1; at >= 0; at--) {
    const removal = costly[at];
    if (!removal) continue;
    freedFrom += removal.freedTokens;
    brokenFrom += estimatePromptTokens(
      input.messages.slice(removal.index, spanEnd),
    );
    spanEnd = removal.index;
    cuts.push({
      at,
      cost: {
        freedTokens: freedFrom,
        brokenTokens: brokenFrom,
        pays: pays(freedFrom, brokenFrom, share),
      },
    });
  }
  const net = (cost: ReshapeCost) =>
    cost.freedTokens - cost.brokenTokens * share;
  const best = cuts
    .filter((cut) => cut.cost.pays)
    .reduce<(typeof cuts)[number] | null>(
      (top, cut) => (!top || net(cut.cost) > net(top.cost) ? cut : top),
      null,
    );
  if (!best) {
    const cheapest = cuts[0]?.cost ?? {
      freedTokens: freeTokens,
      brokenTokens: 0,
      pays: false,
    };
    return { made: [...free], held: costly, cost: cheapest };
  }
  return {
    made: [...costly.slice(best.at), ...free],
    held: costly.slice(0, best.at),
    cost: best.cost,
  };
}
