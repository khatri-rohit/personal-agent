import type { ChatCompletionMessageParam } from 'openai/resources/chat/completions';
import { describe, expect, it } from 'vitest';

import { chooseRemovals, firstChangedIndex, reshapeCost } from './reshape-cost';

const row = (chars: number): ChatCompletionMessageParam => ({ role: 'user', content: 'x'.repeat(chars) });

describe('firstChangedIndex', () => {
  it('is null for the same prompt and for an append', () => {
    const a = [row(10), row(10)];
    expect(firstChangedIndex(a, a.slice())).toBeNull();
    expect(firstChangedIndex(a, [...a, row(10)])).toBeNull();
  });

  it('finds a replaced message by identity, and a removal at the end', () => {
    const a = [row(10), row(10), row(10)];
    expect(firstChangedIndex(a, [a[0]!, row(10), a[2]!])).toBe(1);
    expect(firstChangedIndex(a, a.slice(0, 2))).toBe(2);
  });
});

describe('reshapeCost', () => {
  const long = () => [row(4_000), row(2_000), ...Array.from({ length: 20 }, () => row(4_000))];

  it('a small saving early in a long prompt does not pay: it re-bills the whole cached suffix', () => {
    const before = long();
    const after = [before[0]!, row(400), ...before.slice(2)];
    const cost = reshapeCost({ before, after, rideFrom: before.length, cachedThrough: before.length });
    expect(cost.freedTokens).toBeGreaterThan(0);
    expect(cost.brokenTokens).toBeGreaterThan(cost.freedTokens * 2);
    expect(cost.pays).toBe(false);
  });

  it('a removal near the end pays: little after it is re-billed', () => {
    const before = [...Array.from({ length: 20 }, () => row(4_000)), row(8_000), row(400)];
    const after = [...before.slice(0, 20), row(400), before[21]!];
    expect(reshapeCost({ before, after, rideFrom: before.length, cachedThrough: before.length }).pays).toBe(true);
  });

  it('rides along free after a break already made at this step', () => {
    const before = long();
    const after = [before[0]!, row(400), ...before.slice(2)];
    const cost = reshapeCost({ before, after, rideFrom: 1, cachedThrough: before.length });
    expect(cost.brokenTokens).toBe(0);
    expect(cost.pays).toBe(true);
  });

  it('does not charge messages appended since the last call: they were never cached', () => {
    const before = long();
    const after = [...before.slice(0, 19), row(400), ...before.slice(20)];
    const all = reshapeCost({ before, after, rideFrom: before.length, cachedThrough: before.length });
    const cachedOnly = reshapeCost({ before, after, rideFrom: before.length, cachedThrough: 20 });
    expect(cachedOnly.brokenTokens).toBeLessThan(all.brokenTokens);
    expect(cachedOnly.pays).toBe(true);
  });

  it('a reshape that frees nothing never pays', () => {
    const before = [row(100), row(100)];
    expect(reshapeCost({ before, after: before.slice(), rideFrom: 2, cachedThrough: 2 }).pays).toBe(false);
  });
});

describe('chooseRemovals', () => {
  const messages = Array.from({ length: 30 }, () => row(4_000));

  it('judges each cut: a late removal is made, an early one in the same pass is held', () => {
    // The late cut re-bills two cached messages (~2k tokens with overhead); the early one ~28k.
    const late = { index: 28, freedTokens: 1_500 };
    const early = { index: 2, freedTokens: 1_500 };
    const choice = chooseRemovals({ messages, removals: [early, late], rideFrom: 30, cachedThrough: 30 });
    expect(choice.made).toEqual([late]);
    expect(choice.held).toEqual([early]);
  });

  it('makes removals past the cached prefix or a break already made, free', () => {
    const removals = [{ index: 25, freedTokens: 10 }, { index: 5, freedTokens: 10 }];
    const choice = chooseRemovals({ messages, removals, rideFrom: 20, cachedThrough: 30 });
    expect(choice.made).toEqual([removals[0]]);
    expect(choice.held).toEqual([removals[1]]);
    expect(choice.cost.pays).toBe(false);
  });

  it('an early cut that frees enough takes every removal after it', () => {
    const removals = [{ index: 10, freedTokens: 30_000 }, { index: 20, freedTokens: 100 }];
    const choice = chooseRemovals({ messages, removals, rideFrom: 30, cachedThrough: 30 });
    expect(choice.made.map((removal) => removal.index).sort()).toEqual([10, 20]);
    expect(choice.held).toEqual([]);
  });
});
