import assert from 'node:assert/strict';
import { test } from 'node:test';

import { daysIn } from '../src/dates.js';

test('January has 31 days', () => assert.equal(daysIn(1, 2025), 31));
test('February has 28 days', () => assert.equal(daysIn(2, 2025), 28));
test('February has 29 days in a leap year', () =>
  assert.equal(daysIn(2, 2024), 29));
