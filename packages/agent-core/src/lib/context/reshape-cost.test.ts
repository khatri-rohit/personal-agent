import type { ChatCompletionMessageParam } from 'openai/resources/chat/completions';
import { describe, expect, it } from 'vitest';

import { firstChangedIndex, reshapeCost } from './reshape-cost';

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
  it('a small saving early in a long prompt does not pay: it re-bills the whole suffix', () => {
    const before = [row(4_000), row(2_000), ...Array.from({ length: 20 }, () => row(4_000))];
    const after = [before[0]!, row(400), ...before.slice(2)];
    const cost = reshapeCost({ before, after, rideFrom: before.length });
    expect(cost.freedTokens).toBeGreaterThan(0);
    expect(cost.brokenTokens).toBeGreaterThan(cost.freedTokens * 2);
    expect(cost.pays).toBe(false);
  });

  it('a removal near the end pays: little after it is re-billed', () => {
    const before = [...Array.from({ length: 20 }, () => row(4_000)), row(8_000), row(400)];
    const after = [...before.slice(0, 20), row(400), before[21]!];
    expect(reshapeCost({ before, after, rideFrom: before.length }).pays).toBe(true);
  });

  it('rides along free after a break already made at this step', () => {
    const before = [row(4_000), row(2_000), ...Array.from({ length: 20 }, () => row(4_000))];
    const after = [before[0]!, row(400), ...before.slice(2)];
    const cost = reshapeCost({ before, after, rideFrom: 1 });
    expect(cost.brokenTokens).toBe(0);
    expect(cost.pays).toBe(true);
  });

  it('a reshape that frees nothing never pays', () => {
    const before = [row(100), row(100)];
    expect(reshapeCost({ before, after: before.slice(), rideFrom: 2 }).pays).toBe(false);
  });
});
