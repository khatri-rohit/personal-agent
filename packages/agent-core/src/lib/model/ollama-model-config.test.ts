import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { configureOllama } from './client';
import { listOllamaModels } from './ollama-model-config';

type Shown = { capabilities?: string[]; context?: number };

/** An Ollama with these rows in /api/tags; /api/show knows the models in `shown`. */
function ollama(rows: object[], shown: Record<string, Shown>): void {
  vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
    if (url.endsWith('/api/tags')) return Response.json({ models: rows });
    const known = shown[(JSON.parse(String(init?.body)) as { model: string }).model];
    if (!known) return Response.json({ error: 'not found' }, { status: 404 });
    return Response.json({ capabilities: known.capabilities, model_info: { 'x.context_length': known.context } });
  });
}

let server = 0;
beforeEach(() => {
  // Details are cached by address: each test has its own.
  server += 1;
  configureOllama(() => ({ cloudUrl: `http://cloud-${server}/v1`, localUrl: `http://local-${server}/v1`, apiKey: 'k' }));
});
afterEach(() => vi.unstubAllGlobals());

describe('listOllamaModels', () => {
  it('lists the chat models by name, with their details', async () => {
    ollama([{ name: 'b' }, { name: 'embed' }, { name: 'a' }, {}], {
      a: { capabilities: ['completion', 'tools'], context: 1000 },
      b: { capabilities: ['completion'], context: 2000 },
      embed: { capabilities: ['embedding'] },
    });
    expect(await listOllamaModels('cloud')).toEqual([
      { id: 'a', runsIn: 'cloud', size: null, contextLength: 1000, capabilities: ['completion', 'tools'] },
      { id: 'b', runsIn: 'cloud', size: null, contextLength: 2000, capabilities: ['completion'] },
    ]);
  });

  it('tells a local model from one a local Ollama runs in the cloud, and puts it first', async () => {
    ollama([{ name: 'here', size: 5 }, { name: 'a-there:cloud', size: 1, remote_host: 'https://ollama.com' }], {
      here: { capabilities: ['completion'] },
      'a-there:cloud': { capabilities: ['completion'] },
    });
    expect((await listOllamaModels('local')).map(({ id, runsIn, size }) => [id, runsIn, size])).toEqual([
      ['here', 'local', 5],
      ['a-there:cloud', 'cloud', null],
    ]);
  });

  it('lists a model whose details are not known', async () => {
    ollama([{ name: 'old' }], {});
    expect((await listOllamaModels('local'))[0]).toMatchObject({ id: 'old', capabilities: null, contextLength: null });
  });

  it('says when Ollama is not running', async () => {
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('fetch failed');
    });
    await expect(listOllamaModels('local')).rejects.toThrow(`Ollama is not running at http://local-${server}.`);
  });
});
