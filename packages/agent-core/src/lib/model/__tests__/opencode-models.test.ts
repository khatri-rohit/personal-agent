import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { configureProviders } from '../client';
import { sideCallReasoningEffort } from '../effort-ladder';
import { getModelConfig, listModels } from '../model-config';
import lists from './__fixtures__/opencode-models.json';

let key = 0;
let asked: string[] = [];
let answer: (url: string) => Response;

beforeEach(() => {
  key += 1;
  asked = [];
  answer = (url) => Response.json({ object: 'list', data: url.includes('/go/') ? lists.go : lists.zen });
  configureProviders((provider) => ({
    url: `http://oc/inference${provider === 'opencode-go' ? '/go' : ''}/openai/v1`,
    apiKey: `key-${key}`,
  }));
  vi.stubGlobal('fetch', async (url: string) => {
    asked.push(url);
    return answer(url);
  });
});
afterEach(() => vi.unstubAllGlobals());

describe('the models OpenCode offers', () => {
  it('are the paid chat models that speak our API themselves', async () => {
    expect((await listModels('opencode-go')).map((model) => model.id)).toEqual([
      'deepseek-v4.1-flash',
      'glm-5.3',
      'hy4',
      'kimi-k3.1-pro',
      'mimo-v2.6-pro',
    ]);
    expect((await listModels('opencode')).map((model) => model.id)).toEqual(['glm-5.3', 'mistral-large-4']);
    expect(asked).toEqual(['http://oc/inference/go/v1/models', 'http://oc/inference/v1/models']);
  });

  it('come with the facts a run needs, each offer with its own price', async () => {
    expect(await getModelConfig('kimi-k3.1-pro', 'opencode-go')).toMatchObject({
      contextLength: 1_048_576,
      supportsVision: true,
      thinking: { supported: true, values: ['low', 'high', 'max'], default: 'max' },
      alwaysThinks: true,
      fixedTemperature: true,
      reasoningField: 'reasoning_content',
      price: { input: 2, cachedInput: 0.2, output: 10 },
    });
    const glm = await getModelConfig('glm-5.3', 'opencode-go');
    expect(glm).toMatchObject({ supportsVision: false, thinking: { default: null }, price: { input: 1.4 } });
    expect(glm).not.toHaveProperty('fixedTemperature');
    expect((await getModelConfig('glm-5.3', 'opencode')).price).toEqual({ input: 0.56, cachedInput: 0.104, output: 1.76 });
  });

  it('count the input limit as the window, and `none` as thinking off', async () => {
    const hy4 = await getModelConfig('hy4', 'opencode-go');
    expect(hy4).toMatchObject({ contextLength: 983_040, thinking: { values: [false, 'high'] } });
    expect(hy4).not.toHaveProperty('alwaysThinks');
  });

  it('are refused by name when not offered: free, translated, or unknown', async () => {
    for (const id of ['iceman-contributor-free', 'gpt-6-luna', 'glm-5.2'])
      await expect(getModelConfig(id, 'opencode-go')).rejects.toThrow(`OpenCode Go does not offer ${id}. Pick another model.`);
  });

  it('stay known while OpenCode does not answer, and a wrong key says so', async () => {
    await getModelConfig('glm-5.3', 'opencode');
    answer = () => new Response('busy', { status: 503 });
    expect((await getModelConfig('glm-5.3', 'opencode')).model).toBe('glm-5.3');
    await expect(listModels('opencode')).rejects.toThrow('OpenCode did not list its models (503).');
    answer = () => Response.json({ error: { message: 'Invalid credential' } }, { status: 401 });
    await expect(listModels('opencode')).rejects.toThrow(/did not accept the key/);
  });
});

describe('the effort of a side call', () => {
  it('is the nearest level below for a model that always thinks, else its lowest', async () => {
    const kimi = await getModelConfig('kimi-k3.1-pro', 'opencode-go');
    expect(['off', 'low', 'medium', 'high'].map((wanted) => sideCallReasoningEffort(kimi, wanted as 'off'))).toEqual(['low', 'low', 'low', 'high']);
    const mimo = await getModelConfig('mimo-v2.6-pro', 'opencode-go');
    expect(sideCallReasoningEffort(mimo, 'off')).toBeUndefined();
    expect(sideCallReasoningEffort(await getModelConfig('hy4', 'opencode-go'), 'off')).toBe('none');
  });
});
