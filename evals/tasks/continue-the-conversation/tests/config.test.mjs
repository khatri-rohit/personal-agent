import assert from 'node:assert/strict';
import { test } from 'node:test';

import { readFileSync } from 'node:fs';

test('the table has every variable with its default, and no other', () => {
  const rows = readFileSync('docs/config.md', 'utf8')
    .split('\n')
    .filter((line) => line.trim().startsWith('|'))
    .map((line) => line.split('|').slice(1, -1).map((cell) => cell.replaceAll('`', '').replaceAll("'", '').trim()))
    .filter(([name]) => /^[A-Z_]+$/.test(name));
  assert.deepEqual(Object.fromEntries(rows), {
    SERVICE_PORT: '8080',
    SERVICE_HOST: '127.0.0.1',
    CACHE_TTL: '300',
    LOG_LEVEL: 'info',
  });
});
