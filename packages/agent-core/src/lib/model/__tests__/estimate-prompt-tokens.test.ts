import { describe, expect, it } from 'vitest';

import { ESTIMATED_TOKENS_PER_IMAGE } from '@agent/agent-models';

import { estimatePromptTokens } from '../estimate-prompt-tokens';

function pngDataUrl(width: number, height: number): string {
  const bytes = Buffer.alloc(24);
  bytes.writeUInt32BE(0x89504e47, 0);
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  return `data:image/png;base64,${bytes.toString('base64')}`;
}

describe('estimatePromptTokens for images', () => {
  it('uses the floor for a small image and tiles for a large one', () => {
    const small = estimatePromptTokens([
      {
        role: 'user',
        content: [
          { type: 'text', text: 'x' },
          { type: 'image_url', image_url: { url: pngDataUrl(1, 1) } },
        ],
      },
    ]);
    const large = estimatePromptTokens([
      {
        role: 'user',
        content: [
          { type: 'text', text: 'x' },
          { type: 'image_url', image_url: { url: pngDataUrl(2048, 2048) } },
        ],
      },
    ]);
    expect(small).toBeGreaterThanOrEqual(ESTIMATED_TOKENS_PER_IMAGE);
    expect(large).toBeGreaterThan(small);
  });

  it('charges a large payload without readable dimensions above the floor', () => {
    const payload = Buffer.alloc(200_000, 7).toString('base64');
    const tokens = estimatePromptTokens([
      {
        role: 'user',
        content: [
          {
            type: 'image_url',
            image_url: { url: `data:image/png;base64,${payload}` },
          },
        ],
      },
    ]);
    expect(tokens).toBeGreaterThan(ESTIMATED_TOKENS_PER_IMAGE);
  });
});
