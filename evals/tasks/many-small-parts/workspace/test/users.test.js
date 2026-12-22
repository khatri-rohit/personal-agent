import assert from 'node:assert/strict';
import { test } from 'node:test';

import { findUser } from '../src/users.js';

test('finds a user', () => {
  assert.equal(findUser([{ email: 'a@b.c' }], 'a@b.c').email, 'a@b.c');
});
