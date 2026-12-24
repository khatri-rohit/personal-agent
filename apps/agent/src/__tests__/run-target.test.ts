/** Which folder `pa run` works on, and with which rights. */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { runTarget } from '../run';

let userHome: string;
let project: string;
let other: string;
beforeAll(() => {
  userHome = mkdtempSync(path.join(os.tmpdir(), 'agent-run-'));
  project = path.join(userHome, 'project');
  other = path.join(userHome, 'other');
  mkdirSync(project);
  mkdirSync(other);
});
afterAll(() => rmSync(userHome, { recursive: true, force: true }));

const target = (args: string[], cwd = project) =>
  runTarget(args, cwd, userHome);

describe('runTarget', () => {
  it('works on the folder it is started in', async () => {
    expect(await target(['fix the test'])).toEqual({
      kind: 'workspace',
      workspaceRoot: project,
      posture: 'agent',
      query: 'fix the test',
      provider: 'cloud',
    });
  });

  it('only reads with --ask, wherever the option stands', async () => {
    expect(await target(['--ask', 'why?'])).toMatchObject({
      posture: 'ask',
      query: 'why?',
      provider: 'cloud',
    });
    expect(await target(['why?', '--ask'])).toMatchObject({
      posture: 'ask',
      query: 'why?',
      provider: 'cloud',
    });
  });

  it('works on another folder when one is named', async () => {
    expect(await target(['q', '--workspace', other])).toMatchObject({
      workspaceRoot: other,
    });
    expect(await target(['q', `--workspace=${other}`])).toMatchObject({
      workspaceRoot: other,
    });
  });

  it('uses no folder with --mode home', async () => {
    expect(await target(['q', '--mode', 'home'])).toEqual({
      kind: 'home',
      posture: 'agent',
      query: 'q',
      provider: 'cloud',
    });
  });

  it('answers without files from the user’s home folder, and says why', async () => {
    const result = await target(['q'], userHome);
    expect(result).toMatchObject({
      kind: 'home',
      refused: expect.stringContaining(userHome),
    });
    expect(result).not.toHaveProperty('workspaceRoot');
  });

  it('refuses a named folder that is too broad or missing', async () => {
    await expect(target(['q', '--workspace', userHome])).rejects.toThrow(
      /pick a project folder/,
    );
    await expect(
      target(['q', '--workspace', path.join(userHome, 'none')]),
    ).rejects.toThrow(/does not exist/);
  });

  it('stops at a mistyped option instead of running with edit rights', async () => {
    await expect(target(['why?', '--aks'])).rejects.toThrow(/--aks/);
    await expect(target(['q', '--mode', 'chat'])).rejects.toThrow(/--mode/);
  });

  it('takes a provider with its model', async () => {
    expect(
      await target(['q', '--provider', 'opencode', '--model', 'glm-5.3']),
    ).toMatchObject({ provider: 'opencode', model: 'glm-5.3' });
    await expect(target(['q', '--provider', 'opencode-go'])).rejects.toThrow(
      /needs --model/,
    );
    await expect(target(['q', '--provider', 'zen'])).rejects.toThrow(
      /--provider is one of/,
    );
  });
});
