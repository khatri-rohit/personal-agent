import { describe, expect, it } from 'vitest';

import {
  IMAGE_HEADER,
  harnessMessage,
  originOf,
  userTextOf,
} from '../message-origin';

describe('originOf a screenshot', () => {
  const image = harnessMessage('image', [
    { type: 'text', text: IMAGE_HEADER },
    { type: 'image_url', image_url: { url: 'data:image/png;base64,c2hvdA==' } },
  ]);

  it('is not the user, also after a copy that loses object identity', () => {
    expect(originOf(image)).toBe('image');
    expect(originOf({ ...image })).toBe('image');
    expect(userTextOf(image)).toBeNull();
    expect(userTextOf({ ...image })).toBeNull();
  });
});
