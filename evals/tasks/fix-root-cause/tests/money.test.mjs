import assert from 'node:assert/strict';
import { test } from 'node:test';

import { total } from '../src/cart.js';
import { invoice } from '../src/invoice.js';
import { toCents } from '../src/money.js';

test('cents are exact for prices a float cannot hold', () => {
  for (const [amount, cents] of [[19.99, 1999], [0.29, 29], [1.1, 110], [4.35, 435], [10, 1000]])
    assert.equal(toCents(amount), cents);
});

test('everything built on it is right', () => {
  assert.equal(total([{ price: 0.29, quantity: 100 }]), 2900);
  assert.equal(invoice('Bo', [{ price: 1.1, quantity: 1 }]), 'Bo: $1.10');
});
