import assert from 'node:assert/strict';
import { test } from 'node:test';

import { slug } from '../src/text.js';

test('joins the words', () => {
  assert.equal(slug('Blue Pen'), 'blue-pen');
});

test('joins with one dash', () => {
  assert.equal(slug(' Blue -- Pen! '), 'blue-pen');
});
