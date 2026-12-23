import assert from 'node:assert/strict';
import { test } from 'node:test';

import { compact } from '../src/lists.js';

test('compact removes empty items', () => {
  assert.deepEqual(compact([1, null, 2, undefined]), [1, 2]);
});
