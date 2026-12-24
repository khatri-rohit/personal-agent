import assert from 'node:assert/strict';
import { test } from 'node:test';

import { slug } from '../src/slug.js';

test('every run of other signs becomes one dash, none at the ends', () => {
  assert.equal(slug('Tea & Coffee Bar'), 'tea-coffee-bar');
  assert.equal(slug('  Hello,  World! '), 'hello-world');
});
