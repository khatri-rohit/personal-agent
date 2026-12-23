import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { readModelSettings, resolveModelSettings } from '../model-settings-store';

let home: string;
beforeEach(async () => {
  home = await mkdtemp(path.join(tmpdir(), 'model-settings-'));
});
afterEach(() => rm(home, { recursive: true, force: true }));

const save = (settings: unknown) =>
  writeFile(path.join(home, 'model-settings.json'), JSON.stringify(settings));

describe('a settings file from an earlier version', () => {
  it.each([
    ['a name', 'glm-5.3-flash', 'glm-5.3-flash'],
    ['a cloud pick', { model: 'glm-5.3:cloud', endpoint: 'cloud' }, 'glm-5.3:cloud'],
    ['a local pick', { model: 'llama', endpoint: 'local' }, ''],
  ])('keeps the summary model saved as %s, and drops the sub-agent models', async (_name, summary, kept) => {
    await save({ roles: { fast: 'a', strong: 'b', summary }, webFallbacks: true });
    const settings = await readModelSettings(home);
    expect(settings).toEqual({
      summaryModel: kept,
      thinking: { summary: 'medium', learningReview: 'high' },
      webFallbacks: true,
    });
  });
});

describe('the summary model of a run', () => {
  it('is the chat’s own when none is picked, or when the chat runs on Ollama Local', async () => {
    await save({ summaryModel: '' });
    expect((await resolveModelSettings(home, 'chat-model', 'cloud')).summaryModel).toBe('chat-model');
    await save({ summaryModel: 'other' });
    expect((await resolveModelSettings(home, 'chat-model', 'local')).summaryModel).toBe('chat-model');
  });
});
