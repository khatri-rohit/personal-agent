import { mkdir, mkdtemp, readFile, rename, rm, rmdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { CREDENTIALS_FILE, CredentialsFile } from '../credentials-file';

const URL = 'https://ollama.com/v1';
let home: string;
const file = () => path.join(home, CREDENTIALS_FILE);

beforeEach(async () => {
  home = await mkdtemp(path.join(os.tmpdir(), 'credentials-'));
});
afterEach(() => rm(home, { recursive: true, force: true }));

describe('the saved keys', () => {
  it('reads a file from before, and gives a key only for the address it was saved for', async () => {
    await writeFile(file(), JSON.stringify({ ollama: { url: URL, key: 'k' } }));
    const credentials = new CredentialsFile(home);
    expect(credentials.key('ollama', URL)).toBe('k');
    expect(credentials.key('ollama', 'https://elsewhere/v1')).toBeUndefined();
  });

  it("keeps another provider's key when one is replaced or removed", async () => {
    const other = { url: 'https://other', key: 'theirs' };
    await writeFile(file(), JSON.stringify({ ollama: { url: URL, key: 'old' }, other }));
    const credentials = new CredentialsFile(home);
    await credentials.save('ollama', { url: URL, key: 'new' });
    expect(JSON.parse(await readFile(file(), 'utf8'))).toEqual({ ollama: { url: URL, key: 'new' }, other });
    await credentials.remove('ollama');
    expect(JSON.parse(await readFile(file(), 'utf8'))).toEqual({ other });
  });

  it('does not save over a file that is there but cannot be read, so the other key survives', async () => {
    await writeFile(file(), JSON.stringify({ opencode: { url: 'https://other', key: 'theirs' } }));
    await rename(file(), `${file()}.aside`);
    await mkdir(file());
    const credentials = new CredentialsFile(home);
    await expect(credentials.save('ollama', { url: URL, key: 'k' })).rejects.toThrow();
    await rmdir(file());
    await rename(`${file()}.aside`, file());
    await credentials.save('ollama', { url: URL, key: 'k' });
    expect(credentials.key('opencode', 'https://other')).toBe('theirs');
  });

  it('leaves no file behind once the last key is removed, and removing again is fine', async () => {
    const credentials = new CredentialsFile(home);
    await credentials.save('ollama', { url: URL, key: 'k' });
    await credentials.remove('ollama');
    await credentials.remove('ollama');
    await expect(readFile(file())).rejects.toThrow();
    expect(credentials.key('ollama', URL)).toBeUndefined();
  });

  it('starts again from a file it cannot read', async () => {
    await writeFile(file(), '{ broken');
    const credentials = new CredentialsFile(home);
    expect(credentials.key('ollama', URL)).toBeUndefined();
    await credentials.save('ollama', { url: URL, key: 'k' });
    expect(credentials.key('ollama', URL)).toBe('k');
  });
});
