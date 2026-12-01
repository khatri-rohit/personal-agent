import { describe, expect, it } from 'vitest';

import { skillSummary } from './skill-summary';

describe('skillSummary', () => {
  it('normalizes whitespace and keeps short descriptions intact', () => {
    expect(skillSummary('  Review the\n  current design.  ')).toBe(
      'Review the current design.',
    );
  });

  it('uses a complete sentence when one fits', () => {
    expect(
      skillSummary(
        'Review the current design before changing code. Then explain every trade-off in detail.',
        60,
      ),
    ).toBe('Review the current design before changing code.');
  });

  it('cuts at a clause boundary instead of a word', () => {
    expect(
      skillSummary(
        'Inspect the workspace, identify the affected modules, and explain the implementation sequence.',
        55,
      ),
    ).toBe('Inspect the workspace, identify the affected modules…');
  });

  it('cuts at a word boundary when no sentence or clause fits', () => {
    expect(skillSummary('one two three four five six', 18)).toBe(
      'one two three four…',
    );
  });

  it('handles empty descriptions and hard length limits', () => {
    expect(skillSummary(' \n ')).toBe('No description');
    expect(skillSummary('abcdefghijklmnopqrstuvwxyz', 10)).toBe(
      'abcdefghij…',
    );
  });
});
