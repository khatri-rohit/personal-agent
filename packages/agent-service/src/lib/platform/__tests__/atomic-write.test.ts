import { chmod, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { writeFileAtomic } from '../atomic-write';

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'atomic-write-'));
});
afterEach(() => rm(dir, { recursive: true, force: true }));

describe.skipIf(process.platform === 'win32')('the permissions of a replaced file', () => {
  const modeOf = async (file: string) => (await stat(file)).mode & 0o777;

  it('stay as they are, unless the write names its own', async () => {
    const file = path.join(dir, 'USER.md');
    await writeFile(file, 'old');
    for (const mode of [0o600, 0o666]) {
      await chmod(file, mode);
      await writeFileAtomic(file, 'new');
      expect(await modeOf(file)).toBe(mode);
    }
    await writeFileAtomic(file, 'secret', 0o600);
    expect(await modeOf(file)).toBe(0o600);
    expect(await readFile(file, 'utf8')).toBe('secret');
  });
});
