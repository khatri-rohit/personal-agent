import { describe, expect, it } from 'vitest';

import { withTimeout } from '../timeout';

describe('withTimeout', () => {
  it('a tool that fails after the run was cancelled leaves no unhandled rejection', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (error: unknown) => unhandled.push(error);
    process.on('unhandledRejection', onUnhandled);
    try {
      const run = new AbortController();
      run.abort(new Error('Run cancelled'));
      const failing = Promise.reject(new Error('tool broke'));
      await expect(withTimeout(failing, 0, run.signal)).rejects.toThrow(
        'Run cancelled',
      );
      await new Promise((resolve) => setImmediate(resolve));
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });
});
