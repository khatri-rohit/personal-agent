import assert from 'node:assert/strict';
import { test } from 'node:test';

import { formatMoney } from '../src/money.js';

test('writes two decimals', () => {
  assert.equal(formatMoney(3), '$3.00');
});
