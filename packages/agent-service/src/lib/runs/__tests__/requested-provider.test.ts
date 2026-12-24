import { parseQueuedMessage, parseRunDraft, parseStartRunRequest } from '@agent/agent-models';
import { describe, expect, it } from 'vitest';

describe('the provider a request names', () => {
  it('is read from `provider`, or from the older `local`', () => {
    const start = (body: object) => parseStartRunRequest({ threadId: 't', ...body });
    expect(start({ provider: 'local' })).toMatchObject({ provider: 'local' });
    expect(start({ local: true })).toMatchObject({ provider: 'local' });
    expect(start({ local: false })).toMatchObject({ provider: 'cloud' });
    expect(start({})).not.toHaveProperty('provider');
    expect(start({ provider: 'elsewhere' })).toMatch(/provider must be one of/);
    expect(parseRunDraft({ local: true })).toMatchObject({ provider: 'local' });
  });

  it('is kept for a message queued by an older version', () => {
    const queued = parseQueuedMessage({
      id: 'q',
      queuedAt: '2026-12-01T00:00:00.000Z',
      request: { message: { content: 'hi' }, model: 'llama', local: true },
    });
    expect(queued?.request).toMatchObject({ model: 'llama', provider: 'local' });
  });
});
