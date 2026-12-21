/**
 * One pending user prompt per kind (choice or approval): the id, the abort
 * wiring, and the map the request and resolve paths share.
 */
import { randomUUID } from 'node:crypto';

import { RUN_CANCELLED_REASON } from '@agent/agent-models';

export type PendingTicket<TRequest, TResult> = {
  request: TRequest;
  resolve: (result: TResult) => void;
  reject: (error: Error) => void;
};

export class PendingRequests<TRequest, TResult> {
  private readonly tickets = new Map<string, PendingTicket<TRequest, TResult>>();

  /**
   * Announce a prompt under a fresh id and wait for its answer. A cancel
   * rejects it with the signal's reason and drops it from the map.
   */
  open(
    signal: AbortSignal,
    request: TRequest,
    announce: (id: string) => void,
  ): Promise<TResult> {
    const id = randomUUID();
    announce(id);
    return new Promise<TResult>((resolve, reject) => {
      const onAbort = () => {
        this.tickets.delete(id);
        reject(
          signal.reason instanceof Error
            ? signal.reason
            : new Error(RUN_CANCELLED_REASON),
        );
      };
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });
      this.tickets.set(id, {
        request,
        resolve: (result) => {
          signal.removeEventListener('abort', onAbort);
          resolve(result);
        },
        reject: (error) => {
          signal.removeEventListener('abort', onAbort);
          reject(error);
        },
      });
    });
  }

  /** The open prompt with this id, without consuming it: an invalid answer leaves it open. */
  get(id: string): PendingTicket<TRequest, TResult> | undefined {
    return this.tickets.get(id);
  }

  /** Drop an open prompt: its answer arrived, or the user skipped it. */
  delete(id: string): void {
    this.tickets.delete(id);
  }

  /** Every open prompt, oldest first, for a snapshot of the active run. */
  entries(): Array<[string, PendingTicket<TRequest, TResult>]> {
    return [...this.tickets];
  }
}
