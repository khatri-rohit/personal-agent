import assert from 'node:assert/strict';
import { test } from 'node:test';

import { matches } from '../src/glob.js';

test('a star stays inside one folder', () => {
  assert.ok(matches('*.js', 'a.js'));
  assert.ok(!matches('*.js', 'lib/a.js'));
  assert.ok(matches('**/*.js', 'lib/deep/a.js'));
});

test('braces are alternatives', () => {
  assert.ok(matches('*.{js,ts}', 'a.ts'));
  assert.ok(!matches('*.{js,ts}', 'a.css'));
});
