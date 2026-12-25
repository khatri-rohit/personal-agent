import assert from 'node:assert/strict';
import { test } from 'node:test';

import { shippingCost } from '../src/shipping.js';

test('follows the attached rules', () => {
  assert.equal(shippingCost({ weightKg: 1, total: 20, country: 'DE' }), 4.9);
  assert.equal(shippingCost({ weightKg: 2, total: 20, country: 'DE' }), 4.9);
  assert.equal(shippingCost({ weightKg: 2.5, total: 20, country: 'DE' }), 8.9);
  assert.equal(shippingCost({ weightKg: 1, total: 20, country: 'FR' }), 9.9);
  assert.equal(shippingCost({ weightKg: 9, total: 80, country: 'DE' }), 0);
  assert.equal(shippingCost({ weightKg: 9, total: 80, country: 'FR' }), 13.9);
});
