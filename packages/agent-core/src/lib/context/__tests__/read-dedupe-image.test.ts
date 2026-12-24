/** A repeated look at an image is never answered with a pointer to an earlier one. */
import { describe, expect, it } from 'vitest';

import { ReadDedupe } from '../read-dedupe';

describe('ReadDedupe', () => {
  it('points at an earlier read of text, but never at an earlier look at an image', () => {
    const dedupe = new ReadDedupe();
    const read = (path: string, result: string, id: string) =>
      dedupe.apply(path, { path }, result, 1, id).deduped;
    const text = '[lines 1–1 of 1]\n1\thello';
    expect(read('a.txt', text, 'c1')).toBe(false);
    expect(read('a.txt', text, 'c2')).toBe(true);
    const image = '[image a.png: image/png, 10 bytes]\nThe image is shown.';
    expect(read('a.png', image, 'c3')).toBe(false);
    expect(read('a.png', image, 'c4')).toBe(false);
  });
});
