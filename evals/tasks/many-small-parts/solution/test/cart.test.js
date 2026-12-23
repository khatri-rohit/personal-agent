import assert from 'node:assert/strict';
import { test } from 'node:test';

import { cartTotal } from '../src/cart.js';

test('adds up the lines', () => {
  assert.equal(cartTotal([{ price: 2, qty: 3 }]), 6);
});

test('ignores lines without items', () => {
  assert.equal(cartTotal([{ price: 2, qty: 0 }]), 0);
});
