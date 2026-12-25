/** Run cancellation and optional timeouts around tool promises. */
function cancelled(signal: AbortSignal | undefined): Error {
  return signal?.reason instanceof Error
    ? signal.reason
    : new Error('Run cancelled');
}

export function throwIfAborted(signal: AbortSignal | undefined): void {
  if (!signal?.aborted) return;
  throw cancelled(signal);
}

/** A tool that did not answer in time. Its work was not stopped, so it may still take effect. */
export class ToolTimeout extends Error {
  constructor(timeoutMs: number) {
    super(`Tool timed out after ${timeoutMs}ms`);
    this.name = 'ToolTimeout';
  }
}

/**
 * Settle with `promise`, or reject when the run is cancelled or `timeoutMs`
 * passes first. `timeoutMs <= 0` means no timer: only cancellation applies
 * (for tools that own their timeout and process cleanup).
 */
export function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<T> {
  if (signal?.aborted) {
    // The work already started: its own failure has no reader now, and an unread rejection ends the process.
    promise.catch(() => undefined);
    return Promise.reject(cancelled(signal));
  }

  if (timeoutMs <= 0) {
    return new Promise<T>((resolve, reject) => {
      const onAbort = () => {
        signal?.removeEventListener('abort', onAbort);
        reject(cancelled(signal));
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      promise.then(
        (value) => {
          signal?.removeEventListener('abort', onAbort);
          resolve(value);
        },
        (error) => {
          signal?.removeEventListener('abort', onAbort);
          reject(error);
        },
      );
    });
  }

  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      reject(new ToolTimeout(timeoutMs));
    }, timeoutMs);

    const onAbort = () => {
      cleanup();
      reject(cancelled(signal));
    };

    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    };

    signal?.addEventListener('abort', onAbort, { once: true });

    promise.then(
      (value) => {
        cleanup();
        resolve(value);
      },
      (error: unknown) => {
        cleanup();
        reject(error);
      },
    );
  });
}
