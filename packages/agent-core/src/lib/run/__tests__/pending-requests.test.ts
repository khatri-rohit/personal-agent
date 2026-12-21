import { describe, expect, it } from 'vitest';

import { RUN_CANCELLED_REASON } from '@agent/agent-models';

import { PendingRequests } from '../pending-requests';

describe('PendingRequests', () => {
  it('rejects an open choice on abort with the signal reason and drops the ticket', async () => {
    const pending = new PendingRequests<{ question: string }, { optionIds: string[] }>();
    const controller = new AbortController();
    const ids: string[] = [];

    const answer = pending.open(controller.signal, { question: 'A or B?' }, (id) => ids.push(id));
    expect(ids).toHaveLength(1);
    expect(pending.get(ids[0] ?? '')).toBeDefined();

    controller.abort(new Error(RUN_CANCELLED_REASON));
    await expect(answer).rejects.toThrow(RUN_CANCELLED_REASON);
    expect(pending.get(ids[0] ?? '')).toBeUndefined();
    expect(pending.entries()).toHaveLength(0);
  });

  it('rejects an open approval on abort with the fallback reason when the reason is not an Error', async () => {
    const pending = new PendingRequests<{ command: string }, { action: string }>();
    const controller = new AbortController();
    const ids: string[] = [];

    const answer = pending.open(controller.signal, { command: 'ls' }, (id) => ids.push(id));
    // Node sets a DOMException (an Error) for a bare abort(); a string reason exercises the fallback.
    controller.abort('stop');
    await expect(answer).rejects.toThrow(RUN_CANCELLED_REASON);
    expect(pending.entries()).toHaveLength(0);
  });

  it('settles a resolved ticket and ignores a later abort', async () => {
    const pending = new PendingRequests<{ question: string }, { optionIds: string[] }>();
    const controller = new AbortController();
    const ids: string[] = [];

    const answer = pending.open(controller.signal, { question: 'A or B?' }, (id) => ids.push(id));
    const ticket = pending.get(ids[0] ?? '');
    pending.delete(ids[0] ?? '');
    ticket?.resolve({ optionIds: ['a'] });
    expect(await answer).toEqual({ optionIds: ['a'] });

    controller.abort(new Error(RUN_CANCELLED_REASON));
    expect(pending.entries()).toHaveLength(0);
  });

  it('rejects immediately when the signal is already aborted, without keeping a ticket', async () => {
    const pending = new PendingRequests<{ question: string }, { optionIds: string[] }>();
    const controller = new AbortController();
    controller.abort(new Error(RUN_CANCELLED_REASON));
    const ids: string[] = [];

    const answer = pending.open(controller.signal, { question: 'A or B?' }, (id) => ids.push(id));
    await expect(answer).rejects.toThrow(RUN_CANCELLED_REASON);
    expect(ids).toHaveLength(1);
    expect(pending.entries()).toHaveLength(0);
  });
});
