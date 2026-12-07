import type { OllamaEndpoint, OllamaListedModel } from '@agent/agent-models';
import { describe, expect, it } from 'vitest';

import { DEFAULT_CLOUD_MODEL, resolveModel } from './resolve-model';

const model = (id: string, runsIn: OllamaEndpoint, capabilities = ['completion', 'tools']): OllamaListedModel => ({
  id,
  runsIn,
  capabilities,
  size: null,
  contextLength: null,
});

describe('resolveModel, cloud', () => {
  const models = [model('glm-5.2', 'cloud'), model('gpt-oss:120b', 'cloud')];
  const resolve = (wanted: string, list: OllamaListedModel[] | null = models) =>
    resolveModel({ provider: 'cloud', wanted, models: list, lastLocal: '' });

  it('uses the name the provider lists, for one saved under its other name', () => {
    expect(resolve('glm-5.2:cloud')).toBe('glm-5.2');
    expect(resolve('gpt-oss:120b-cloud')).toBe('gpt-oss:120b');
    expect(resolve('glm-5.2', [model('glm-5.2:cloud', 'cloud')])).toBe('glm-5.2:cloud');
  });

  it('never moves to a model the person did not choose', () => {
    expect(resolve('retired-model')).toBe('retired-model');
    expect(resolve('glm-5.2:cloud', null)).toBe('glm-5.2:cloud');
  });

  it('has a default', () => {
    expect(resolve('')).toBe(DEFAULT_CLOUD_MODEL);
  });
});

describe('resolveModel, local', () => {
  const models = [model('a-remote:cloud', 'cloud'), model('b-plain', 'local', ['completion']), model('c-tools', 'local')];
  const resolve = (wanted: string, lastLocal = '', list: OllamaListedModel[] | null = models) =>
    resolveModel({ provider: 'local', wanted, models: list, lastLocal });

  it('keeps an installed model, else the last one used', () => {
    expect(resolve('b-plain')).toBe('b-plain');
    expect(resolve('glm-5.2', 'b-plain')).toBe('b-plain');
  });

  it('picks by itself only a model that runs on that machine, with tools if there is one', () => {
    expect(resolve('glm-5.2')).toBe('c-tools');
    expect(resolve('', '', [model('a-remote:cloud', 'cloud')])).toBe('');
  });

  it('waits for the list', () => {
    expect(resolve('c-tools', '', null)).toBe('c-tools');
  });
});
