import { expect, it, vi } from 'vitest';
import type { LedgerResponse } from '@agent/agent-models';

import { createThreadSession } from './thread-session';

type Transport = NonNullable<Parameters<typeof createThreadSession>[1]>;

const chat: LedgerResponse = {
  messages: [
    {
      id: 'msg_t_1',
      threadId: 't',
      runId: null,
      role: 'user',
      content: 'hello',
      status: 'complete',
      createdAt: '',
    },
  ],
  lastSeq: 1,
  snapshot: null,
  plan: null,
};

it('says a chat could not be loaded instead of showing it empty, and loads it on the next try', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const fetchLedger = vi
    .fn<Transport['fetchLedger']>()
    .mockRejectedValueOnce(new Error('EBUSY'))
    .mockResolvedValue(chat);
  const session = createThreadSession('t', { fetchLedger } as unknown as Transport);
  expect(session.getSnapshot().ledger).toBe('loading');

  await vi.waitFor(() => expect(session.getSnapshot().ledger).toBe('failed'));
  await session.reload();
  expect(session.getSnapshot()).toMatchObject({ ledger: 'ready', messages: [{ content: 'hello' }] });
  session.dispose();
});
