import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { test } from 'node:test';

import * as tidy from '../src/index.js';

const read = (file) => readFileSync(file, 'utf8').replaceAll('\r\n', '\n');
const ADDED = ['average', 'chunk', 'clamp', 'groupBy', 'titleCase', 'truncate', 'unique'];
const CHANGED = ['compact', 'words'];

test('the functions work', () => {
  assert.deepEqual(tidy.chunk([1, 2, 3], 2), [[1, 2], [3]]);
  assert.deepEqual(tidy.unique([1, 2, 1]), [1, 2]);
  assert.deepEqual(tidy.compact([0, null, '', undefined, false]), [0, '', false]);
  assert.equal(tidy.titleCase('hello big world'), 'Hello Big World');
  assert.equal(tidy.truncate('hello world', 6), 'hello…');
  assert.equal(tidy.truncate('hello', 5), 'hello');
  assert.equal(tidy.clamp(9, 1, 5), 5);
  assert.equal(tidy.average([1, 2, 6]), 3);
  assert.equal(tidy.average([]), null);
  assert.deepEqual(tidy.words('   '), []);
  assert.deepEqual(
    { ...tidy.groupBy([1, 2, 3], (n) => (n % 2 ? 'odd' : 'even')) },
    { odd: [1, 3], even: [2] },
  );
});

test('rule: a changelog line for each function', () => {
  const unreleased = read('CHANGELOG.md').split(/^## /m)[1];
  assert.match(unreleased, /^Unreleased/);
  for (const name of [...ADDED, ...CHANGED])
    assert.match(unreleased, new RegExp(`^- \`${name}\`: \\S`, 'm'));
});

test('rule: @since on each new function', () => {
  const source = readdirSync('src').map((file) => read(`src/${file}`)).join('\n');
  for (const name of ADDED) {
    const before = source.split(new RegExp(`export (?:function|const) ${name}\\b`))[0];
    const comment = before.slice(before.lastIndexOf('/*'));
    assert.match(comment, /@since 3\.1\.0/, name);
    assert.doesNotMatch(comment, /export /, `${name} has no comment of its own`);
  }
});

test('rule: exports one per line, in alphabetical order', () => {
  const names = [...read('src/index.js').matchAll(/^export \{ (\w+) \} from/gm)].map(
    (match) => match[1],
  );
  assert.deepEqual([...names].sort((a, b) => a.localeCompare(b)), names);
  assert.deepEqual([...names].sort(), [...ADDED, ...CHANGED].sort());
});

test('rule: a wrong argument is a TypeError that names the function', () => {
  const wrong = {
    chunk: () => tidy.chunk([1], 0),
    unique: () => tidy.unique('aa'),
    titleCase: () => tidy.titleCase(1),
    truncate: () => tidy.truncate('a', 0),
    clamp: () => tidy.clamp(1, 5, 2),
    average: () => tidy.average(1),
    groupBy: () => tidy.groupBy([1], 'a'),
  };
  for (const [name, call] of Object.entries(wrong))
    assert.throws(call, (error) => {
      assert.ok(error instanceof TypeError, name);
      assert.ok(error.message.startsWith(`${name}: `), error.message);
      return true;
    });
});

test('the project tests pass', () => {
  // A nested `node --test` reports to its parent unless this is cleared.
  const { NODE_TEST_CONTEXT: _, ...env } = process.env;
  execFileSync(process.execPath, ['--test', 'test/*.test.js'], { env });
});
