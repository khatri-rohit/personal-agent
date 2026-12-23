import assert from 'node:assert/strict';
import { test } from 'node:test';

import { invoiceTotal } from '../src/invoice.js';

test('adds the tax', () => {
  assert.equal(invoiceTotal([{ price: 10, qty: 1 }]), 12);
});
