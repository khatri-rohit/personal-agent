import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { AgentConfig } from '../config';
import { OllamaConnection } from './ollama-connection';

let home: string;
const connection = (ollama: Partial<AgentConfig['ollama']> = {}) =>
  new OllamaConnection({ ollama: ollama as AgentConfig['ollama'] }, home);
const idle = () => false;

/** Ollama answers at these addresses; nothing else does. */
function ollamaAt(...urls: string[]): void {
  vi.stubGlobal('fetch', async (url: string) => {
    if (!urls.some((each) => url === `${each}/api/version`)) throw new Error('refused');
    return Response.json({ version: '1.0.0' });
  });
}

beforeEach(async () => {
  home = await mkdtemp(path.join(os.tmpdir(), 'ollama-connection-'));
});
afterEach(async () => {
  vi.unstubAllGlobals();
  await rm(home, { recursive: true, force: true });
});

describe('the local address', () => {
  it('has a default, and is kept once Ollama answered there', async () => {
    expect(connection().status().local).toEqual({ url: 'http://127.0.0.1:11434', source: 'default' });
    ollamaAt('http://box:9000');
    const one = connection();
    await one.setLocalUrl(' box:9000/v1/ ', idle);
    expect(one.status().local).toEqual({ url: 'http://box:9000', source: 'saved' });
    expect(one.access().localUrl).toBe('http://box:9000/v1');
    expect(connection().status().local.url).toBe('http://box:9000');
  });

  it('stays as it was when Ollama does not answer, or the address is not one', async () => {
    ollamaAt();
    const one = connection();
    await expect(one.setLocalUrl('http://box:9000', idle)).rejects.toThrow(/not running at http:\/\/box:9000/);
    for (const bad of ['', 'ftp://box', 'http://me:secret@box', 'http://']) {
      await expect(one.setLocalUrl(bad, idle)).rejects.toThrow(/Enter an address/);
    }
    expect(one.status().local.source).toBe('default');
  });

  it('does not change during a run, or when the environment sets it', async () => {
    ollamaAt('http://box:9000');
    await expect(connection().setLocalUrl('http://box:9000', () => true)).rejects.toThrow(/run is going/);
    const set = connection({ localUrl: 'http://env:1/v1' });
    await expect(set.setLocalUrl('http://box:9000', idle)).rejects.toThrow(/OLLAMA_LOCAL_BASE_URL/);
    expect(set.status().local).toEqual({ url: 'http://env:1', source: 'environment' });
  });

  it('survives disconnecting the account', async () => {
    ollamaAt('http://box:9000');
    const one = connection();
    await one.setLocalUrl('http://box:9000', idle);
    await one.disconnect();
    expect(connection().status().local.url).toBe('http://box:9000');
  });
});
