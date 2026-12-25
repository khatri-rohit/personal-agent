import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type * as checkpointsModule from '../checkpoints';

type Checkpoints = typeof checkpointsModule;

let agentHome: string;
let root: string;

beforeEach(async () => {
  agentHome = await mkdtemp(path.join(os.tmpdir(), 'checkpoint-home-'));
  root = await mkdtemp(path.join(os.tmpdir(), 'checkpoint-work-'));
  await put('one.txt', 'start');
  await put('two.txt', 'start');
});

afterEach(async () => {
  await rm(agentHome, { recursive: true, force: true });
  await rm(root, { recursive: true, force: true });
});

const put = (name: string, text: string) => writeFile(path.join(root, name), text);
const read = (name: string) => readFile(path.join(root, name), 'utf8');

/** A new process: what the module remembers is gone, what is on disk is not. */
async function start() {
  vi.resetModules();
  return vi.importActual<Checkpoints>('../checkpoints');
}

const of = (runId: string) => ({ agentHome, root, runId });
const all = (...runIds: string[]) => ({ agentHome, root, runIds });

describe('a run the agent did not finish', () => {
  it('is listed and undone after the next start, and the list says its end is not certain', async () => {
    const first = await start();
    await first.checkpointBefore(of('r1'));
    await put('one.txt', 'run 1');
    await first.checkpointAfter(of('r1'));
    await first.checkpointBefore(of('r2'));
    await put('two.txt', 'run 2, then the process ended');

    const next = await start();
    const changes = await next.runChanges(all('r1', 'r2'));
    expect(changes.files.map((file) => file.path)).toEqual(['one.txt', 'two.txt']);
    expect(changes.end).toBe('cut_off');
    expect((await next.runChanges(all('r1'))).end).toBeUndefined();

    await put('one.txt', 'edited by the user since');
    const undone = await next.revertRuns(all('r1', 'r2'));
    expect(undone).toMatchObject({ restored: ['two.txt'], conflicts: ['one.txt'] });
    expect(await read('two.txt')).toBe('start');
    expect(await read('one.txt')).toBe('edited by the user since');
  });

  it('ends where the next run starts, so that run is not taken for its work', async () => {
    const first = await start();
    await first.checkpointBefore(of('r1'));
    await put('one.txt', 'run 1, then the process ended');

    const next = await start();
    await next.checkpointBefore(of('r2'));
    await put('two.txt', 'run 2');
    await next.checkpointAfter(of('r2'));
    expect((await next.runChanges(all('r1'))).files.map((file) => file.path)).toEqual(['one.txt']);
  });

  it('is never passed off as undone while its end is missing', async () => {
    const checkpoints = await start();
    await checkpoints.checkpointBefore(of('r1'));
    await put('one.txt', 'run 1');
    await checkpoints.checkpointAfter(of('r1'));
    await checkpoints.checkpointBefore(of('r2'));
    await put('two.txt', 'run 2');

    expect((await checkpoints.runChanges(all('r1', 'r2'))).end).toBe('missing');
    expect((await checkpoints.revertRuns(all('r1', 'r2'))).lastRunMissing).toBe(true);
    expect((await checkpoints.runChanges(all('r2'))).available).toBe(false);
  });

  it('gets no end when it is from before ends were recorded', async () => {
    const old = await start();
    await old.checkpointBefore(of('r1'));
    await put('one.txt', 'run 1, long ago');
    const [folder] = await readdir(path.join(agentHome, 'checkpoints'));
    await rm(path.join(agentHome, 'checkpoints', folder ?? '', 'cut-off-runs-end.txt'));

    // Not at the first start that records ends, and not at any later one.
    for (const text of ['run 1, long ago', 'work of the user since', 'more of it']) {
      await put('one.txt', text);
      const next = await start();
      expect((await next.runChanges(all('r1'))).available).toBe(false);
      await expect(next.revertRuns(all('r1'))).rejects.toThrow('No snapshot exists');
      expect(await read('one.txt')).toBe(text);
    }

    // A run cut off after that still gets one.
    await (await start()).checkpointBefore(of('r2'));
    await put('two.txt', 'run 2, then the process ended');
    expect((await (await start()).runChanges(all('r2'))).end).toBe('cut_off');
  });
});
