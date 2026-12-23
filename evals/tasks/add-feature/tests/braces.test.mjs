import assert from 'node:assert/strict';
import { test } from 'node:test';

import { matches } from '../src/glob.js';

test('alternatives', () => {
  assert.ok(matches('*.{js,ts}', 'a.js'));
  assert.ok(matches('*.{js,ts}', 'a.ts'));
  assert.ok(!matches('*.{js,ts}', 'a.css'));
  assert.ok(!matches('*.{js,ts}', 'a.{js,ts}'));
  assert.ok(matches('{src,test}/**/*.{js,ts}', 'test/deep/a.ts'));
});

test('an open brace alone is a plain character', () => {
  assert.ok(matches('a{b', 'a{b'));
  assert.ok(!matches('a{b', 'ab'));
});

test('what worked before still works', () => {
  assert.ok(matches('*.js', 'a.js'));
  assert.ok(!matches('*.js', 'lib/a.js'));
  assert.ok(!matches('a.js', 'axjs'));
});
