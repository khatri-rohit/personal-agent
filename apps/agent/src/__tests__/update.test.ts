import { describe, expect, it } from 'vitest';

import { needsUpdate, parseNpmVersion } from '../update';

describe('parseNpmVersion', () => {
  it('takes the first non-empty line', () => {
    expect(parseNpmVersion('1.2.3\n')).toBe('1.2.3');
    expect(parseNpmVersion('  0.1.2\r\nextra\n')).toBe('0.1.2');
  });

  it('returns null when npm printed nothing useful', () => {
    expect(parseNpmVersion('')).toBeNull();
    expect(parseNpmVersion('   \n')).toBeNull();
  });
});

describe('needsUpdate', () => {
  it('is false only when the installed version matches latest', () => {
    expect(needsUpdate('0.1.2', '0.1.2')).toBe(false);
    expect(needsUpdate('0.1.1', '0.1.2')).toBe(true);
    expect(needsUpdate(null, '0.1.2')).toBe(true);
    expect(needsUpdate(undefined, '0.1.2')).toBe(true);
  });
});
