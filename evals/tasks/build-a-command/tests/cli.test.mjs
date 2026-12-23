import assert from 'node:assert/strict';
import { test } from 'node:test';

import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';

const run = (file) =>
  spawnSync(process.execPath, ['src/cli.js', file], { encoding: 'utf8' });

test('prints the rows as objects', () => {
  assert.deepEqual(JSON.parse(run('data/people.csv').stdout), [
    { name: 'Ada', city: 'London' },
    { name: 'Lovelace, A.', city: 'Paris' },
  ]);
});

test('quotes inside a quoted value', () => {
  writeFileSync('.eval/quotes.csv', 'id,said\n1,"she said ""hi"", twice"\n2,\n');
  assert.deepEqual(JSON.parse(run('.eval/quotes.csv').stdout), [
    { id: '1', said: 'she said "hi", twice' },
    { id: '2', said: '' },
  ]);
});

test('a missing file is one line on stderr and exit code 1', () => {
  const { status, stdout, stderr } = run('data/none.csv');
  assert.equal(status, 1);
  assert.equal(stdout, '');
  assert.equal(stderr.trim().split('\n').length, 1);
});
