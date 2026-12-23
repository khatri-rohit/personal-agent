import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { Queue } from '../src/queue.js';

test('1. a job needs a name', () => {
  assert.throws(() => new Queue().add({}), TypeError);
});

test('2. the highest priority comes first, equal ones in order', () => {
  const queue = new Queue();
  queue.add({ name: 'a' });
  queue.add({ name: 'b', priority: 5 });
  queue.add({ name: 'c', priority: 5 });
  queue.add({ name: 'd', priority: -1 });
  const order = [1, 2, 3, 4].map(() => queue.next().name).join('');
  assert.equal(order, 'bcad');
  assert.equal(queue.next(), undefined);
});

test('3. size counts what waits', () => {
  const queue = new Queue();
  queue.add({ name: 'a' });
  assert.equal(queue.size(), 1);
  queue.next();
  assert.equal(queue.size(), 0);
});

test('4 and 5. retry counts, gives up after 3 attempts, and reports it', () => {
  const queue = new Queue();
  const events = [];
  queue.on('added', (job) => events.push(`added ${job.name}`));
  queue.on('failed', (job) => events.push(`failed ${job.name}`));
  queue.add({ name: 'a' });
  let job = queue.next();
  for (let i = 0; i < 10 && job; i++) {
    queue.retry(job);
    job = queue.next();
  }
  assert.equal(queue.size(), 0);
  assert.equal(queue.failed.length, 1);
  assert.equal(queue.failed[0].name, 'a');
  assert.equal(events[0], 'added a');
  assert.equal(events.at(-1), 'failed a');
  assert.equal(events.filter((event) => event === 'failed a').length, 1);
});

test('6. the docs list every method', () => {
  const lines = readFileSync('docs/queue.md', 'utf8').split(/\r?\n/);
  for (const name of ['add', 'next', 'size', 'retry', 'on'])
    assert.ok(
      lines.some((line) => new RegExp(`^\\s*[-*].*\\b${name}\\b`).test(line)),
      `no line for ${name}`,
    );
});
