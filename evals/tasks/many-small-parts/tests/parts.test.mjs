import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import * as shop from '../src/index.js';

const read = (file) => readFileSync(file, 'utf8').replaceAll('\r\n', '\n');

test('1. cartTotal ignores lines without items', () => {
  const lines = [
    { price: 2, qty: 3 },
    { price: 9, qty: 0 },
    { price: 9, qty: -1 },
  ];
  assert.equal(shop.cartTotal(lines), 6);
});

test('2. invoiceTotal takes a tax rate', () => {
  const lines = [{ price: 100, qty: 1 }];
  assert.equal(Math.round(shop.invoiceTotal(lines, 0.07)), 107);
  assert.equal(Math.round(shop.invoiceTotal(lines, 0)), 100);
  assert.equal(Math.round(shop.invoiceTotal(lines)), 120);
});

test('3. reserve refuses what is not there, and leaves the stock alone', () => {
  const stock = { pen: 1 };
  assert.throws(() => shop.reserve(stock, 'pen', 2), RangeError);
  assert.throws(() => shop.reserve(stock, 'cup', 1), RangeError);
  assert.equal(stock.pen, 1);
  assert.equal(shop.reserve(stock, 'pen', 1), 0);
});

test('4. findUser ignores upper and lower case', () => {
  assert.ok(shop.findUser([{ email: 'Ann@Shop.com' }], 'ann@shop.COM'));
});

test('5 and 8. slug is exported and clean', () => {
  assert.equal(shop.slug('  Blue -- Pen, 2 pack! '), 'blue-pen-2-pack');
});

test('6 and 8. parseDate is exported and refuses dates that do not exist', () => {
  assert.equal(shop.parseDate('2026-02-30'), null);
  assert.equal(shop.parseDate('2026-13-01'), null);
  assert.equal(shop.parseDate('2024-02-29').getUTCDate(), 29);
});

test('7. formatMoney separates thousands', () => {
  assert.equal(shop.formatMoney(1234.5), '$1,234.50');
  assert.equal(shop.formatMoney(1234567), '$1,234,567.00');
  assert.equal(shop.formatMoney(3), '$3.00');
});

test('9. the version is 1.4.0', () => {
  assert.equal(JSON.parse(read('package.json')).version, '1.4.0');
});

test('10. the changelog names every changed function, above 1.3.2', () => {
  const [, newest] = read('CHANGELOG.md').split(/^## /m);
  assert.match(newest, /^1\.4\.0/);
  for (const name of [
    'cartTotal',
    'invoiceTotal',
    'reserve',
    'findUser',
    'slug',
    'parseDate',
    'formatMoney',
  ])
    assert.match(newest, new RegExp(name));
});

test('11. the readme table has the new rows', () => {
  assert.match(read('README.md'), /^\|\s*`slug/m);
  assert.match(read('README.md'), /^\|\s*`parseDate/m);
});

test('12. every module has a new test, and they pass', () => {
  for (const name of ['cart', 'invoice', 'stock', 'users', 'text', 'dates', 'money'])
    assert.ok(
      read(`test/${name}.test.js`).match(/\b(test|it)\(/g).length > 1 ||
        read(`test/${name}.test.js`).match(/assert/g).length > 3,
      `test/${name}.test.js has no new test`,
    );
  // A nested `node --test` reports to its parent unless this is cleared.
  const { NODE_TEST_CONTEXT: _, ...env } = process.env;
  execFileSync(process.execPath, ['--test', 'test/*.test.js'], { env });
});
