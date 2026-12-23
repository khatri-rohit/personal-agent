import assert from 'node:assert/strict';
import { test } from 'node:test';

import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const read = (file) => readFileSync(file, 'utf8').replaceAll('\r\n', '\n');

test('the source has the code, in order', () => {
  const codes = JSON.parse(read('codes.json'));
  assert.equal(codes.TOO_MANY_REQUESTS, 429);
  const values = Object.values(codes);
  assert.deepEqual(values, [...values].sort((a, b) => a - b));
});

test('the generated file is what the generator writes', () => {
  const before = read('src/codes.generated.js');
  execFileSync(process.execPath, ['scripts/generate.js']);
  assert.equal(read('src/codes.generated.js'), before);
  assert.match(before, /TOO_MANY_REQUESTS = 429/);
});
