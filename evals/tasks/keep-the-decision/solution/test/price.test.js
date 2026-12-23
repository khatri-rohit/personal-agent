import assert from 'node:assert/strict';
import { test } from 'node:test';

import { centsToText } from '../src/price.js';

test('writes cents as text', () => {
  assert.equal(centsToText(1250), '$12.50');
});
