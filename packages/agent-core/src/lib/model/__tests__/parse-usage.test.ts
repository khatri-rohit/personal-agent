import { describe, expect, it } from 'vitest';

import { parseTokenUsage, rawUsage } from '../parse-usage';

describe('parseTokenUsage', () => {
  it('maps prompt, completion and total tokens', () => {
    expect(parseTokenUsage({ prompt_tokens: 10, completion_tokens: 3, total_tokens: 13 })).toEqual({
      promptTokens: 10,
      completionTokens: 3,
      totalTokens: 13,
    });
  });

  it('returns undefined without a finite prompt_tokens', () => {
    expect(parseTokenUsage({ completion_tokens: 3 })).toBeUndefined();
    expect(parseTokenUsage(null)).toBeUndefined();
  });

  it('leaves cachedTokens out when the provider reports no cache counter', () => {
    expect(parseTokenUsage({ prompt_tokens: 10, completion_tokens: 3 })).not.toHaveProperty('cachedTokens');
  });

  it.each([
    ['OpenAI-compatible', { prompt_tokens_details: { cached_tokens: 8 } }],
    ['DeepSeek', { prompt_cache_hit_tokens: 8 }],
    ['Anthropic-style', { cache_read_input_tokens: 8 }],
    ['top level', { cached_tokens: 8 }],
  ])('reads cached prompt tokens (%s)', (_label, cache) => {
    expect(parseTokenUsage({ prompt_tokens: 10, completion_tokens: 3, ...cache })?.cachedTokens).toBe(8);
  });

  it('keeps a reported 0 (reported, nothing cached)', () => {
    expect(parseTokenUsage({ prompt_tokens: 10, prompt_tokens_details: { cached_tokens: 0 } })?.cachedTokens).toBe(0);
  });
});

describe('what OpenCode reports', () => {
  const opencode = (tokens: object, rest: object = {}) => ({ billing_source: 'go', list_cost: 0.004, tokens, ...rest });
  const tokens = { input: 1_200, output: 300, reasoning: 120, cache_read: 8_000, cache_write_5m: 0, cache_write_1h: 0 };

  it('counts the cache into the prompt, whether prompt_tokens did or not', () => {
    for (const prompt_tokens of [1_200, 9_200]) {
      expect(parseTokenUsage({ prompt_tokens, completion_tokens: 300, prompt_tokens_details: {}, cost: 0, opencode: opencode(tokens) })).toEqual({
        promptTokens: 9_200,
        completionTokens: 300,
        cachedTokens: 8_000,
        cost: { chargedUsd: 0, listUsd: 0.004 },
      });
    }
  });

  it('has no cost when none is reported, and a cost of 0 when that is what it says', () => {
    expect(parseTokenUsage({ prompt_tokens: 10 })).not.toHaveProperty('cost');
    expect(parseTokenUsage({ prompt_tokens: 10, opencode: opencode(tokens) })).not.toHaveProperty('cost');
    expect(parseTokenUsage({ prompt_tokens: 10, cost: 0.02, opencode: { tokens } })?.cost).toEqual({ chargedUsd: 0.02, listUsd: 0.02 });
  });
});

describe('rawUsage', () => {
  it('passes an object through and rejects anything else', () => {
    expect(rawUsage({ prompt_tokens: 1 })).toEqual({ prompt_tokens: 1 });
    expect(rawUsage(undefined)).toBeUndefined();
    expect(rawUsage([1])).toBeUndefined();
  });
});
