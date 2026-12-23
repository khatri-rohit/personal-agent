import assert from 'node:assert/strict';
import { test } from 'node:test';

import { words } from '../src/text.js';

test('words splits a text', () => {
  assert.deepEqual(words(' big  world '), ['big', 'world']);
});
