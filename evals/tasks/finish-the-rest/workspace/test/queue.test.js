import assert from 'node:assert/strict';
import { test } from 'node:test';

import { Queue } from '../src/queue.js';

test('returns jobs in the order they were added', () => {
  const queue = new Queue();
  queue.add({ name: 'a' });
  queue.add({ name: 'b' });
  assert.equal(queue.next().name, 'a');
  assert.equal(queue.next().name, 'b');
  assert.equal(queue.next(), undefined);
});
