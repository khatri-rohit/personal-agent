import assert from 'node:assert/strict';
import { test } from 'node:test';

import { invoice } from '../src/invoice.js';

test('an invoice shows the total', () => {
  assert.equal(invoice('Ada', [{ price: 19.99, quantity: 3 }]), 'Ada: $59.97');
});
