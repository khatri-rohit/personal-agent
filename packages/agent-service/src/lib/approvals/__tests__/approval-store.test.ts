import { mkdir, mkdtemp, readdir, rename, rm, rmdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { ApprovalGrant, ApprovalRule } from '@agent/agent-models';

import { ApprovalStore } from '../approval-store';

let home: string;

beforeEach(async () => {
  home = await mkdtemp(path.join(os.tmpdir(), 'approval-store-'));
});

afterEach(async () => {
  await rm(home, { recursive: true, force: true });
});

const command = (...tokens: string[]): ApprovalGrant => ({ kind: 'command', tokens });

const commandRule = (tokens: string[], scope: ApprovalRule['scope']): ApprovalRule => ({
  kind: 'command',
  tokens,
  scope,
});

describe('ApprovalStore', () => {
  it('keeps a session rule in memory only; no allowlist file is written', async () => {
    const store = new ApprovalStore(home);
    await store.graduate(command('npm', 'run'), 'session', 'repo');
    expect(store.rules('repo')).toEqual([commandRule(['npm', 'run'], 'session')]);
    await expect(readdir(path.join(home, 'allowlists'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('persists an always-allow rule to disk; a fresh store loads it', async () => {
    const store = new ApprovalStore(home);
    await store.graduate(command('nx', 'run'), 'persistent', 'repo');
    const reloaded = new ApprovalStore(home);
    await reloaded.load('repo');
    expect(reloaded.rules('repo')).toEqual([commandRule(['nx', 'run'], 'persistent')]);
  });

  it('does not write over saved rules it could not read, and reads them on the next load', async () => {
    await new ApprovalStore(home).graduate(command('nx', 'run'), 'persistent', 'repo');
    const dir = path.join(home, 'allowlists');
    const [name = ''] = await readdir(dir);
    const file = path.join(dir, name);
    await rename(file, `${file}.aside`);
    await mkdir(file);
    const store = new ApprovalStore(home);
    await store.load('repo');
    expect(store.rules('repo')).toEqual([]);
    await expect(store.graduate(command('git'), 'persistent', 'repo')).rejects.toThrow();
    await rmdir(file);
    await rename(`${file}.aside`, file);
    await store.load('repo');
    expect(store.rules('repo')).toEqual([commandRule(['nx', 'run'], 'persistent')]);
  });

  it('graduating the same rule twice keeps one entry', async () => {
    const store = new ApprovalStore(home);
    await store.graduate({ kind: 'path', pathPrefix: 'src' }, 'persistent', 'repo');
    await store.graduate({ kind: 'path', pathPrefix: 'src' }, 'persistent', 'repo');
    const reloaded = new ApprovalStore(home);
    await reloaded.load('repo');
    expect(reloaded.rules('repo')).toEqual([{ kind: 'path', pathPrefix: 'src', scope: 'persistent' }]);
  });

  it('skips malformed allowlist entries instead of failing the run', async () => {
    const store = new ApprovalStore(home);
    await store.graduate(command('seed'), 'persistent', 'repo');
    const dir = path.join(home, 'allowlists');
    const [file] = await readdir(dir);
    await writeFile(
      path.join(dir, file!),
      `${JSON.stringify({
        rules: [
          { kind: 'command', tokens: ['kept'] },
          { kind: 'nonsense' },
          5,
          { kind: 'command', tokens: [] },
        ],
      })}\n`,
    );
    const reloaded = new ApprovalStore(home);
    await reloaded.load('repo');
    expect(reloaded.rules('repo')).toEqual([commandRule(['kept'], 'persistent')]);
  });
});