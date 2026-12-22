import assert from 'node:assert/strict';
import { test } from 'node:test';

import { formatPrice } from '../src/price.js';

test('writes cents as text', () => {
  assert.equal(formatPrice(1250), '$12.50');
});
