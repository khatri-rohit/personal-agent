import assert from 'node:assert/strict';
import { test } from 'node:test';

import { receipt } from '../src/receipt.js';

test('prints one line per item', () => {
  assert.match(receipt([{ name: 'Pen', cents: 150 }]), /^Pen: \$1\.50/);
});
