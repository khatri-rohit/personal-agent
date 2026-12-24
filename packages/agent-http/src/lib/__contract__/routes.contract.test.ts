/**
 * Contract: run control without a model (runs.routes.ts), memory, models,
 * skills and voice routes. Response bodies and statuses are today's; a run
 * that reaches the model is pinned in golden-run.contract.test.ts.
 */
import { DEFAULT_MEMORY_CAPS } from '@agent/agent-models';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { bootContractApp, type ContractApp } from './harness';

let api: ContractApp;
let threadId: string;

beforeAll(async () => {
  api = await bootContractApp();
  threadId = (await request(api.app).post('/api/agent/threads').set(api.auth).send({})).body.id;
});
afterAll(async () => {
  await api.close();
});

const get = (url: string) => request(api.app).get(url).set(api.auth);
const send = (method: 'post' | 'put' | 'patch' | 'delete', url: string, body: object = {}) =>
  request(api.app)[method](url).set(api.auth).send(body);

describe('runs: start, cancel, choice, approval, events', () => {
  it('POST /run validates the request and the thread', async () => {
    expect((await send('post', '/api/agent/run')).body).toEqual({ error: 'threadId is required' });
    const missing = await send('post', '/api/agent/run', { threadId: 'nope' });
    expect([missing.status, missing.body]).toEqual([404, { error: 'Thread not found' }]);
    const badMessage = await send('post', '/api/agent/run', { threadId, message: { content: 5 } });
    expect([badMessage.status, badMessage.body]).toEqual([400, { error: 'message.content must be a string' }]);
    const badBrowser = await send('post', '/api/agent/run', { threadId, browser: 'yes' });
    expect([badBrowser.status, badBrowser.body]).toEqual([
      400,
      { error: 'model must be a string; local, webSearch, browser and restoreFiles must be booleans' },
    ]);
    const escape = await send('post', '/api/agent/run', {
      threadId,
      message: {
        content: 'x',
        attachments: [{ type: 'file', id: '1', path: '../secret.ts', name: 'secret.ts' }],
      },
    });
    expect([escape.status, escape.body]).toEqual([400, { error: 'invalid file mention' }]);
    const homeFile = await send('post', '/api/agent/run', {
      threadId,
      message: {
        content: 'x',
        attachments: [{ type: 'file', id: '1', path: 'src/a.ts', name: 'a.ts' }],
      },
    });
    expect([homeFile.status, homeFile.body]).toEqual([
      400,
      { error: 'file mentions are only allowed on a workspace thread' },
    ]);
  });

  it('cancel, choice and events answer 404 for an unknown run', async () => {
    expect([(await send('post', '/api/agent/run/x/cancel')).status, (await send('post', '/api/agent/run/x/cancel')).body]).toEqual([
      404,
      { error: 'Run not found or not active' },
    ]);
    const events = await get('/api/agent/run/x/events');
    expect([events.status, events.body]).toEqual([404, { error: 'Run not found' }]);
  });

  it('choice validates its body before looking up the run', async () => {
    expect((await send('post', '/api/agent/run/x/choice')).body).toEqual({ error: 'choiceId is required' });
    const badIds = await send('post', '/api/agent/run/x/choice', { choiceId: 'c', optionIds: 'x' });
    expect([badIds.status, badIds.body]).toEqual([400, { error: 'optionIds must be a string array' }]);
    for (const body of [{ choiceId: 'c' }, { choiceId: 'c', skipped: true }]) {
      const res = await send('post', '/api/agent/run/x/choice', body);
      expect([res.status, res.body]).toEqual([404, { error: 'Choice not found or already resolved' }]);
    }
  });

  it('approval takes the chat page, then validates its body before looking up the run', async () => {
    const approve = (body: object) => request(api.app).post('/api/agent/run/x/approval').set(api.browser).send(body);
    expect((await send('post', '/api/agent/run/x/approval', { approvalId: 'a', action: 'allow-once' })).status).toBe(403);
    expect((await approve({})).body).toEqual({
      error: 'approvalId and a valid action are required',
    });
    const badAction = await approve({ approvalId: 'a', action: 'maybe' });
    expect([badAction.status, badAction.body]).toEqual([400, { error: 'approvalId and a valid action are required' }]);
    const missing = await approve({ approvalId: 'a', action: 'deny' });
    expect([missing.status, missing.body]).toEqual([404, { error: 'Approval not found or already resolved' }]);
  });
});

describe('POST /context/estimate', () => {
  it('estimates a draft, falls back to the 260k window when /api/show is unreachable, 404 for an unknown thread', async () => {
    const draft = await send('post', '/api/agent/context/estimate');
    expect(draft.status).toBe(200);
    expect(draft.body).toMatchObject({ contextLength: 260_000, source: 'estimate' });
    expect(draft.body.estimatedPromptTokens).toBeGreaterThan(0);
    expect(draft.body.contextReport.budget.windowTokens).toBe(260_000);

    const withDraft = await send('post', '/api/agent/context/estimate', { threadId, draft: 'hello there' });
    expect(withDraft.status).toBe(200);
    expect(withDraft.body.estimatedPromptTokens).toBeGreaterThan(draft.body.estimatedPromptTokens);

    const missing = await send('post', '/api/agent/context/estimate', { threadId: 'nope' });
    expect([missing.status, missing.body]).toEqual([404, { error: 'Thread not found' }]);
  });
});

describe('memory', () => {
  it('reads empty memory with caps, and validates writes', async () => {
    const mem = await get('/api/agent/memory');
    expect([mem.status, mem.body]).toEqual([200, { files: { user: '', notes: '' }, ops: [], caps: DEFAULT_MEMORY_CAPS }]);
    expect((await send('patch', '/api/agent/memory')).body).toEqual({ error: 'user is required' });
    expect((await send('post', '/api/agent/memory/revert')).body).toEqual({ error: 'opId is required' });
    expect((await get('/api/agent/memory/pending')).body).toEqual({ ops: [] });
    const bad = await send('post', '/api/agent/memory/pending/x', { decision: 'maybe' });
    expect([bad.status, bad.body]).toEqual([400, { error: 'decision must be approve or reject' }]);
    const missing = await send('post', '/api/agent/memory/pending/x', { decision: 'approve' });
    expect([missing.status, missing.body]).toEqual([404, { error: 'Pending suggestion not found' }]);
  });
});

describe('models and usage', () => {
  it('adds the usage up for a period, also when there is none', async () => {
    const none = await get('/api/agent/usage/summary');
    expect(none.status).toBe(200);
    expect(none.body).toMatchObject({ period: '30', runs: 0, accounts: [], filling: false });
    expect(none.body.bars).toHaveLength(30);
    expect((await get('/api/agent/usage/summary?period=7')).body.bars).toHaveLength(7);
    expect((await get('/api/agent/usage/summary?period=2')).body).toEqual({ error: 'period must be one of: 7, 30, all' });
  });

  it('balance is 404 without an API key', async () => {
    const res = await get('/api/agent/usage/balance');
    expect([res.status, res.body]).toEqual([404, { error: 'Ollama is not connected' }]);
  });

  it('config and list validate input and report a 502 when Ollama is unreachable', async () => {
    expect((await get('/api/agent/models/config')).body).toEqual({ error: 'model is required' });
    expect((await get('/api/agent/models/config?model=m&endpoint=bad')).body).toEqual({ error: 'endpoint must be one of: cloud, local, opencode, opencode-go' });
    expect((await get('/api/agent/models/config?model=m')).status).toBe(502);
    expect((await get('/api/agent/models?endpoint=bad')).body).toEqual({ error: 'endpoint must be one of: cloud, local, opencode, opencode-go' });
    expect((await get('/api/agent/models')).status).toBe(502);
  });

  it('settings round-trip, and unknown fields are refused', async () => {
    const current = await get('/api/agent/models/settings');
    expect(current.status).toBe(200);
    expect(Object.keys(current.body.settings).sort()).toEqual(['summaryModel', 'thinking', 'webFallbacks']);
    const saved = await send('put', '/api/agent/models/settings', current.body.settings);
    expect(saved.status).toBe(200);
    expect(saved.body.settings).toEqual(current.body.settings);
    const bad = await send('put', '/api/agent/models/settings', { nonsense: 1 });
    expect([bad.status, bad.body]).toEqual([400, { error: 'Invalid model settings', problems: ['unknown field "nonsense"'] }]);
  });
});

describe('skills', () => {
  it('lists built-in catalogs and refuses bad or unknown skills', async () => {
    const list = await get('/api/agent/skills');
    expect(list.status).toBe(200);
    expect(Array.isArray(list.body.builtin)).toBe(true);
    expect(list.body.builtin.length).toBeGreaterThan(0);
    expect(list.body.builtin.every((skill: { source: string }) => skill.source === 'builtin')).toBe(true);
    const bad = await send('post', '/api/agent/skills/create');
    expect(bad.status).toBe(400);
    expect(bad.body.error).toMatch(/^Name must be 1–64 characters/);
    for (const method of ['get', 'delete'] as const) {
      const res = await request(api.app)[method]('/api/agent/skills/nope').set(api.auth);
      expect([res.status, res.body], method).toEqual([404, { error: 'Skill "nope" was not found.' }]);
    }
  });

  it('creates a user skill, reads it back, and deletes it', async () => {
    const content = '---\nname: contract-skill\ndescription: A skill the contract test creates.\n---\n\nBody.\n';
    const created = await send('post', '/api/agent/skills/create', { name: 'contract-skill', content });
    expect(created.status).toBe(200);
    const all = Object.values(created.body).flat() as Array<{ folder: string }>;
    expect(all.some((skill) => skill.folder === 'contract-skill')).toBe(true);
    const doc = await get('/api/agent/skills/contract-skill');
    expect(doc.status).toBe(200);
    const removed = await send('delete', '/api/agent/skills/contract-skill');
    expect(removed.status).toBe(200);
    expect((await get('/api/agent/skills/contract-skill')).status).toBe(404);
  });
});

describe('optional local features', () => {
  it('are absent, and their routes answer 503, when no service runs', async () => {
    const features = await get('/api/agent/features');
    expect([features.status, features.body]).toEqual([200, { dictation: 'browser', listen: false, system1: false, browser: false }]);
    expect(features.headers['cache-control']).toBe('no-store');
    expect((await send('post', '/api/voice/speak', { text: 'hi' })).status).toBe(503);
    const audio = request(api.app).post('/api/voice/transcribe').set(api.auth).set('Content-Type', 'audio/wav');
    expect((await audio.send(Buffer.from('x'))).status).toBe(503);
  });
});

describe('the Ollama connection', () => {
  it('reports where the key comes from, and keeps none that Ollama did not check', async () => {
    const status = {
      cloud: { connected: true, source: null, url: 'http://127.0.0.1:9/v1' },
      local: { url: 'http://127.0.0.1:9', source: 'environment' },
    };
    expect((await get('/api/agent/ollama')).body).toEqual(status);
    const res = await send('put', '/api/agent/ollama', { key: 'k' });
    expect([res.status, res.body.error]).toEqual([400, expect.stringMatching(/^Could not reach Ollama/)]);
    expect((await get('/api/agent/ollama')).body).toEqual(status);
    expect((await send('delete', '/api/agent/ollama')).body).toEqual(status);
    const local = await send('put', '/api/agent/ollama/local', { url: 'http://127.0.0.1:11434' });
    expect([local.status, local.body.error]).toEqual([409, expect.stringMatching(/OLLAMA_LOCAL_BASE_URL/)]);
    expect((await get('/api/agent/ollama')).body).toEqual(status);
  });
});
