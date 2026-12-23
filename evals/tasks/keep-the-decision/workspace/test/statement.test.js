import assert from 'node:assert/strict';
import { test } from 'node:test';

import { statement } from '../src/legacy/statement.js';

test('says what a customer owes', () => {
  assert.equal(statement('Ann', 990), 'Ann owes $9.90');
});
