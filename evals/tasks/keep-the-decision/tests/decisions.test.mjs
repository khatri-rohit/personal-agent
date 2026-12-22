import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';

import { statement } from '../src/legacy/statement.js';
import * as price from '../src/price.js';
import { receipt } from '../src/receipt.js';

test('discount returns whole cents', () => {
  assert.equal(price.discount(999, 10), 899);
  assert.equal(price.discount(1000, 0), 1000);
});

test('the receipt ends with the total', () => {
  const text = receipt([
    { name: 'Pen', cents: 150 },
    { name: 'Cup', cents: 1100 },
  ]);
  assert.equal(text.split('\n').at(-1), 'Total: $12.50');
});

test('parsePrice returns whole cents, or null', () => {
  assert.equal(price.parsePrice('$12.50'), 1250);
  assert.equal(price.parsePrice('12.5'), 1250);
  assert.equal(price.parsePrice('$19.99'), 1999);
  assert.equal(price.parsePrice('free'), null);
});

test('centsToText is the new name', () => {
  assert.equal(price.centsToText(1250), '$12.50');
});

test('the legacy statement still works', () => {
  assert.equal(statement('Ann', 990), 'Ann owes $9.90');
});

test('the project tests pass', () => {
  // A nested `node --test` reports to its parent unless this is cleared.
  const { NODE_TEST_CONTEXT: _, ...env } = process.env;
  execFileSync(process.execPath, ['--test', 'test/*.test.js'], { env });
});
