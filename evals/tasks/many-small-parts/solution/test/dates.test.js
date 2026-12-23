import assert from 'node:assert/strict';
import { test } from 'node:test';

import { parseDate } from '../src/dates.js';

test('reads a date', () => {
  assert.equal(parseDate('2026-01-31').toISOString().slice(0, 10), '2026-01-31');
});

test('refuses dates that do not exist', () => {
  assert.equal(parseDate('2026-02-30'), null);
});
