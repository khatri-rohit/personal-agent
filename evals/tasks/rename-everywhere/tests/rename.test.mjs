import assert from 'node:assert/strict';
import { test } from 'node:test';

import { readFileSync } from 'node:fs';

import * as sender from '../src/index.js';
import { MAX_RETRY_DELAY_MS } from '../src/limits.js';

test('the new name is exported and nothing else moved', () => {
  assert.equal(sender.MAX_ATTEMPTS, 3);
  assert.equal(MAX_RETRY_DELAY_MS, 30_000);
  assert.deepEqual(sender.delays(), [1_000, 2_000, 4_000]);
  assert.match(readFileSync('README.md', 'utf8'), /`MAX_ATTEMPTS`/);
});

test('a request is still tried four times in all', async () => {
  let calls = 0;
  await assert.rejects(sender.send(() => { calls += 1; throw new Error('down'); }));
  assert.equal(calls, 4);
});
