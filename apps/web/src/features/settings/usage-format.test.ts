import { describe, expect, it } from 'vitest';

import { formatTokens, formatUsd } from './usage-format';

describe('usage numbers', () => {
  it('are short, and round into the next unit instead of past it', () => {
    expect([0, 95, 1_000, 819_600, 999_600, 13_370_029, 454_491_153, 1_200_000_000].map(formatTokens)).toEqual(['0', '95', '1K', '820K', '1M', '13.4M', '454M', '1.2B']);
  });

  it('never show a small cost as nothing', () => {
    expect([0, 0.004, 0.01, 144.2208].map(formatUsd)).toEqual(['$0.00', '< $0.01', '$0.01', '$144.22']);
  });
});
