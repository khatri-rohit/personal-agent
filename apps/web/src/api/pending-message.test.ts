/** The hand-over of the first message from the home page to the new chat. */
import { describe, expect, it } from 'vitest';

import { stashPendingMessage, takePendingMessage } from './agent-client';

describe('the first message of a new chat', () => {
  it('reaches its own chat once, whatever its size', () => {
    const dataUrl = `data:image/png;base64,${'A'.repeat(12_000_000)}`;
    const attachments = [{ id: '1', mimeType: 'image/png', dataUrl }];
    stashPendingMessage('t1', { content: 'look', attachments });
    expect(takePendingMessage('t2')).toBeNull();
    expect(takePendingMessage('t1')?.attachments).toEqual(attachments);
    expect(takePendingMessage('t1')).toBeNull();
  });
});
