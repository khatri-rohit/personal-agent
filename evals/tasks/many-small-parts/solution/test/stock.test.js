import assert from 'node:assert/strict';
import { test } from 'node:test';

import { reserve } from '../src/stock.js';

test('returns what is left', () => {
  assert.equal(reserve({ pen: 5 }, 'pen', 2), 3);
});

test('refuses what is not there', () => {
  assert.throws(() => reserve({ pen: 1 }, 'pen', 2), RangeError);
});
