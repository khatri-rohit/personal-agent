/**
 * Contract: chats on OpenCode, end to end through the HTTP app, against a fake
 * OpenCode that refuses what the real one refuses: a wrong key, a request
 * without a session, reasoning that is not sent back, a null assistant text,
 * an empty tool list, and a temperature where the model takes none.
 */
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer, type IncomingHttpHeaders, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';

import type { AgentEvent, ProviderId } from '@agent/agent-models';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { bootContractApp, listen, localFetch, type ContractApp } from './harness';

const KEY = 'fake-opencode-key';
const NO_TEMPERATURE = ['kimi-k3.1-pro'];

/** A row of OpenCode's model list, as far as we read it. */
const row = (id: string, facts: { price?: number; api?: string; temperature?: boolean } = {}) => ({
  id,
  type: 'chat',
  recommended_api: facts.api ?? 'chat-completions',
  modalities: { input: ['text'] },
  capabilities: {
    tools: { supported: true },
    reasoning: { supported: true, effort: ['low', 'high', 'max'] },
    temperature: facts.temperature ?? true,
  },
  limit: { context: 1_000_000 },
  cost: { text: { input: { price: facts.price ?? 1, cache: { read: 0.1 } }, output: { price: facts.price ?? 1 } } },
  api: { [facts.api ?? 'chat-completions']: { compatibility: { reasoning_field: 'reasoning_content' } } },
});
const GO_MODELS = [row('deepseek-v4.1-flash'), row('glm-5.3')];
const MODELS = [
  row('glm-5.3'),
  row('kimi-k3.1-pro', { temperature: false }),
  row('claude-haiku-5-5', { api: 'messages' }),
  row('deepseek-v4.1-flash-free', { price: 0 }),
];

type Message = { role: string; content: unknown; reasoning_content?: string; tool_calls?: unknown[] };
type Body = { model: string; stream?: boolean; temperature?: number; tools?: unknown[]; reasoning_effort?: string; messages: Message[] };
type Seen = { url: string; headers: IncomingHttpHeaders; body: Body };
type Reply = (res: ServerResponse) => void;

let seen: Seen[] = [];
/** What the next streamed calls answer, in order. */
let script: Reply[] = [];

const json = (res: ServerResponse, status: number, body: object) =>
  void res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));

const refuse =
  (status: number, type: string, message: string, metadata?: object): Reply =>
  (res) => {
    json(res, status, { type: 'error', error: { type, message }, ...(metadata ? { metadata } : {}) });
  };

const USAGE = {
  prompt_tokens: 1_000,
  completion_tokens: 50,
  prompt_tokens_details: {},
  cost: 0,
  opencode: { billing_source: 'go', list_cost: 0.002, allowance: 0.001, tokens: { input: 200, output: 50, cache_read: 800 } },
};

function stream(deltas: object[], finish: string | null): Reply {
  return (res) => {
    res.writeHead(200, { 'content-type': 'text/event-stream' });
    const send = (chunk: object) => res.write(`data: ${JSON.stringify({ id: '1', object: 'chat.completion.chunk', ...chunk })}\n\n`);
    for (const delta of deltas) send({ choices: [{ index: 0, delta }] });
    if (finish) {
      send({ choices: [{ index: 0, delta: {}, finish_reason: finish }] });
      send({ choices: [], usage: USAGE });
      res.write('data: [DONE]\n\n');
    }
    res.end();
  };
}

const readFileStep = (id: string, thought: string) =>
  stream(
    [
      { reasoning_content: thought.slice(0, 4) },
      { reasoning_content: thought.slice(4) },
      { tool_calls: [{ index: 0, id, function: { name: 'read_file', arguments: JSON.stringify({ path: `${id}.txt` }) } }] },
    ],
    'tool_calls',
  );
const answer = (text: string) => stream([{ reasoning_content: 'done' }, { content: text }], 'stop');

function problemWith({ headers, body }: Seen): Reply | null {
  if (headers.authorization !== `Bearer ${KEY}`) return refuse(401, 'AuthError', 'Unauthorized');
  if (!headers['x-opencode-session']) return refuse(400, 'MissingSessionID', 'Request is missing x-opencode-session');
  if (body.tools?.length === 0) return refuse(400, 'invalid_request_error', 'tools must not be empty');
  if (body.temperature !== undefined && NO_TEMPERATURE.includes(body.model)) return refuse(400, 'invalid_request_error', 'temperature is fixed');
  const assistants = body.messages.filter((message) => message.role === 'assistant');
  if (assistants.some((message) => typeof message.content !== 'string')) return refuse(400, 'invalid_request_error', 'expected string, received null');
  if (body.tools && assistants.some((message) => typeof message.reasoning_content !== 'string'))
    return refuse(400, 'invalid_request_error', 'The `reasoning_content` in the thinking mode must be passed back to the API.');
  return null;
}

let api: ContractApp;
let appServer: Server;
let base: string;
let fake: Server;
let folder: string;

beforeAll(async () => {
  fake = createServer((req, res) => {
    const url = req.url ?? '';
    if (url.endsWith('/v1/models')) return json(res, 200, { object: 'list', data: url.includes('/go/') ? GO_MODELS : MODELS });
    if (url.endsWith('/go/v1/usage')) {
      const meter = (percent: number, status = 'ok') => ({ status, percent, resetsAt: '2027-01-04T00:00:00.000Z' });
      return json(res, 200, { usage: { rolling: meter(30), weekly: meter(100, 'rate-limited'), monthly: meter(50) } });
    }
    let text = '';
    req.on('data', (chunk) => (text += chunk));
    req.on('end', () => {
      const call: Seen = { url, headers: req.headers, body: JSON.parse(text) as Body };
      seen.push(call);
      const problem = problemWith(call);
      if (problem) return problem(res);
      if (!call.body.stream)
        return json(res, 200, { choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: 'Reads two files for you' } }], usage: USAGE });
      (script.shift() ?? answer('nothing scripted'))(res);
    });
  });
  await new Promise<void>((resolve) => fake.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${(fake.address() as AddressInfo).port}`;

  api = await bootContractApp({ OPENCODE_API_KEY: KEY, OPENCODE_BASE_URL: `${origin}/inference` });
  vi.stubGlobal('fetch', async (...args: Parameters<typeof fetch>) => {
    if (!String(args[0]).startsWith(origin)) throw new Error(`network is disabled in contract tests: ${String(args[0])}`);
    return localFetch(...args);
  });
  ({ server: appServer, base } = await listen(api.app));
  folder = await mkdtemp(path.join(os.tmpdir(), 'agent-opencode-ws-'));
  await writeFile(path.join(folder, 'one.txt'), 'first\n');
  await writeFile(path.join(folder, 'two.txt'), 'second\n');
});
afterAll(async () => {
  await new Promise((resolve) => appServer.close(resolve));
  await api.close();
  await new Promise((resolve) => {
    fake.close(resolve);
    fake.closeAllConnections();
  });
  await rm(folder, { recursive: true, force: true }).catch(() => undefined);
});
beforeEach(() => {
  seen = [];
  script = [];
});

const post = (url: string, body: object) => request(api.app).post(url).set(api.auth).send(body);

async function newThread(kind: 'home' | 'workspace'): Promise<string> {
  const res = await post('/api/agent/threads', { kind, model: 'm', ...(kind === 'workspace' ? { workspaceRoot: folder } : {}) });
  return res.body.id as string;
}

const send = (threadId: string, provider: ProviderId, model: string, content = 'Read both files.') =>
  post('/api/agent/run', { threadId, provider, model, message: { content } });

async function run(...args: Parameters<typeof send>): Promise<{ runId: string; events: AgentEvent[] }> {
  const started = await send(...args);
  expect(started.body).toHaveProperty('runId');
  const { runId } = started.body as { runId: string };
  const res = await localFetch(`${base}/api/agent/run/${runId}/events?fromSeq=0`, { headers: api.auth });
  const events = (await res.text())
    .split('\n')
    .filter((line) => line.startsWith('data: {'))
    .map((line) => JSON.parse(line.slice(6)) as AgentEvent);
  return { runId, events };
}

const settled = (events: AgentEvent[]) => events.find((event) => event.type === 'run.settled');
const runError = (events: AgentEvent[]) => events.find((event) => event.type === 'run.error') as { error: string } | undefined;
const mainCalls = () => seen.filter((call) => call.body.stream);
const jsonl = async (file: string) => (await readFile(file, 'utf8')).split('\n').filter(Boolean).map((line) => JSON.parse(line));

describe('a workspace chat on OpenCode Go', () => {
  it('sends the reasoning back unchanged, names its conversation, and records what the run cost', async () => {
    const threadId = await newThread('workspace');
    script = [readFileStep('one', 'First, one.'), readFileStep('two', 'Then two.'), answer('Both read.')];
    const { runId, events } = await run(threadId, 'opencode-go', 'deepseek-v4.1-flash');
    expect(runError(events)).toBeUndefined();
    expect(events.filter((event) => event.type === 'tool.completed')).toHaveLength(2);

    const last = mainCalls().at(-1)!;
    expect(last.url).toBe('/inference/go/openai/v1/chat/completions');
    expect(last.body.messages.filter((message) => message.role === 'assistant').map((message) => message.reasoning_content)).toEqual(['First, one.', 'Then two.']);

    // The title too: OpenCode refuses a Go request that names no conversation.
    expect(seen.some((call) => !call.body.stream && call.body.reasoning_effort === 'low')).toBe(true);
    for (const call of seen) {
      expect(call.headers['x-opencode-session']).toBe(threadId);
      expect(call.headers['user-agent']).toBe('pa-ai/0.0.0-contract');
    }

    const session = path.join(api.home, 'sessions', threadId);
    expect((await jsonl(path.join(session, 'traces', `${runId}.jsonl`))).find((row) => row.type === 'run_start')).toMatchObject({ provider: 'opencode-go' });
    await vi.waitFor(async () => {
      const row = (await jsonl(path.join(api.home, 'usage', 'usage.jsonl'))).find((each) => each.runId === runId);
      expect(row).toMatchObject({ endpoint: 'opencode-go', balanceBefore: null, balanceAfter: null, usage: { own: { promptTokens: 3_000, completionTokens: 150 } } });
      expect(row.usage.own.cost.chargedUsd).toBe(0);
      expect(row.usage.own.cost.listUsd).toBeCloseTo(0.006, 9);
    });

    // The next message: the earlier run's reasoning is not stored, and the request is still one OpenCode takes.
    script = [answer('Yes.')];
    const next = await run(threadId, 'opencode-go', 'deepseek-v4.1-flash', 'Sure?');
    expect(runError(next.events)).toBeUndefined();
    expect((await request(api.app).get(`/api/agent/threads/${threadId}`).set(api.auth)).body).toMatchObject({ provider: 'opencode-go', model: 'deepseek-v4.1-flash' });
  });

  it('pauses at the plan limit and names it, with its reset', async () => {
    const limit = refuse(429, 'GoUsageLimitError', 'Go usage limit exceeded', { limitName: 'weekly' });
    script = [readFileStep('one', 'First.'), limit, limit, limit];
    const { events } = await run(await newThread('workspace'), 'opencode-go', 'glm-5.3');
    expect(runError(events)).toBeUndefined();
    expect(settled(events)).toMatchObject({ incomplete: true });
    const hit = events.find((event) => event.type === 'limit.hit') as { reason: string };
    expect(hit.reason).toMatch(/OpenCode Go weekly usage limit reached \(resets .+\)/);
  }, 20_000);

  it('is not for Home chats', async () => {
    const res = await send(await newThread('home'), 'opencode-go', 'glm-5.3');
    expect(res.body.error).toMatch(/OpenCode Go is for coding agents/);
    expect(seen).toEqual([]);
  });
});

describe('the OpenCode account', () => {
  const get = async (url: string) => (await request(api.app).get(url).set(api.auth)).body;

  it('says where its key is from and how much of the Go plan is used', async () => {
    expect(await get('/api/agent/opencode')).toMatchObject({
      source: 'environment',
      go: { rolling: { usedPercent: 30, reached: false }, weekly: { usedPercent: 100, reached: true }, monthly: { usedPercent: 50 } },
    });
  });

  it('has its runs and small calls in the usage, with what OpenCode charged', async () => {
    script = [answer('Hello.')];
    await run(await newThread('home'), 'opencode', 'glm-5.3');
    await vi.waitFor(async () => {
      const { accounts } = await get('/api/agent/usage/summary?period=7');
      expect(accounts).toHaveLength(1);
      expect(accounts[0]).toMatchObject({ account: 'opencode', viaLocalRuns: 0 });
      const glm = accounts[0].models.find((model: { model: string }) => model.model === 'glm-5.3');
      expect(glm).toMatchObject({ chargedUsd: 0, unpricedRuns: 0 });
      // More tokens than its runs read: the title is counted too.
      expect(glm.promptTokens).toBeGreaterThan(glm.runs * 1_000);
    });
  });
});

describe('a chat on OpenCode, pay as you go', () => {
  it('leaves the temperature out for a model that takes none', async () => {
    script = [answer('Hello.')];
    const { events } = await run(await newThread('home'), 'opencode', 'kimi-k3.1-pro');
    expect(runError(events)).toBeUndefined();
    expect(mainCalls()[0]!.body).not.toHaveProperty('temperature');
    script = [answer('Hello.')];
    await run(await newThread('home'), 'opencode', 'glm-5.3');
    expect(mainCalls().at(-1)!.url).toBe('/inference/openai/v1/chat/completions');
    expect(mainCalls().at(-1)!.body.temperature).toBe(0.65);
  });

  it('pauses when the credit is gone, and stops with an error the user can act on for a refusal', async () => {
    script = [refuse(402, 'CreditLimitExceeded', 'Credit limit exceeded.')];
    const broke = await run(await newThread('home'), 'opencode', 'glm-5.3');
    expect((broke.events.find((event) => event.type === 'limit.hit') as { reason: string }).reason).toMatch(/OpenCode has no credit left/);

    script = [refuse(403, 'permission_error', 'This model is not available in your region.')];
    const refused = await run(await newThread('home'), 'opencode', 'glm-5.3');
    expect(runError(refused.events)?.error).toMatch(/This model is not available in your region\. Check your plan, regions/);
  });

  it('does not take a busy model for a limit', async () => {
    const busy = refuse(429, 'rate_limit_error', 'Upstream request failed: overloaded');
    script = [busy, busy, busy];
    const { events } = await run(await newThread('home'), 'opencode', 'glm-5.3');
    expect(events.some((event) => event.type === 'limit.hit')).toBe(false);
    expect(runError(events)?.error).toMatch(/overloaded/);
  }, 20_000);

  it('asks once more when a reply breaks off, or is stopped before the model read it', async () => {
    script = [stream([{ content: 'Hel' }], null), answer('Hello.')];
    const cut = await run(await newThread('home'), 'opencode', 'glm-5.3');
    expect(events(cut, 'assistant.completed').at(-1)).toMatchObject({ content: 'Hello.' });

    const emptied: Reply = (res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: '' }, finish_reason: 'content_filter' }], usage: { prompt_tokens: 0, completion_tokens: 0 } })}\n\n`);
      res.end('data: [DONE]\n\n');
    };
    script = [emptied, answer('Hello again.')];
    const filtered = await run(await newThread('home'), 'opencode', 'glm-5.3');
    expect(events(filtered, 'assistant.completed').at(-1)).toMatchObject({ content: 'Hello again.' });
  }, 20_000);

  it('refuses a model that is not offered before anything is stored', async () => {
    const threadId = await newThread('home');
    for (const id of ['claude-haiku-5-5', 'deepseek-v4.1-flash-free', 'glm-5.2'])
      expect((await send(threadId, 'opencode', id)).body.error).toBe(`OpenCode does not offer ${id}. Pick another model.`);
    expect((await request(api.app).get(`/api/agent/threads/${threadId}/ledger`).set(api.auth)).body.messages).toEqual([]);
    expect(seen).toEqual([]);
  });
});

function events(result: { events: AgentEvent[] }, type: AgentEvent['type']): AgentEvent[] {
  return result.events.filter((event) => event.type === type);
}
