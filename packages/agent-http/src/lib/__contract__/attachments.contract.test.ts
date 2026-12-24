/**
 * An attached file through the real HTTP app with a scripted model: its text
 * goes to a blob, the ledger and the prompt hold a reference, and the model
 * reads it with `read_attachment`.
 */
import { createHash } from 'node:crypto';
import { access, readFile } from 'node:fs/promises';
import path from 'node:path';

import type * as AgentCore from '@agent/agent-core';
import type { ModelTurn } from '@agent/agent-models';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { bootContractApp, type ContractApp } from './harness';

type Msg = { role: string; content?: unknown };
const model = vi.hoisted(() => ({
  prompts: [] as { messages: Msg[]; tools: string[] }[],
  read: null as string | null,
  gate: null as Promise<void> | null,
}));

vi.mock('@agent/agent-core', async (importOriginal) => {
  const actual = await importOriginal<typeof AgentCore>();
  return {
    ...actual,
    createStreamModelCall:
      () =>
      async (_model: string, messages: Msg[], tools: { definitions: Array<{ function: { name: string } }> }): Promise<ModelTurn> => {
        model.prompts.push({ messages: structuredClone(messages), tools: tools.definitions.map((d) => d.function.name) });
        await model.gate;
        const usage = { promptTokens: 100, completionTokens: 5 };
        if (model.read && messages.at(-1)?.role !== 'tool') {
          return {
            content: '',
            toolCalls: [{ id: `r${model.prompts.length}`, type: 'function', function: { name: 'read_attachment', arguments: JSON.stringify({ file_id: model.read }) } }],
            finishReason: 'tool_calls',
            usage,
          };
        }
        return { content: 'done', toolCalls: [], finishReason: 'stop', usage };
      },
    getModelConfig: async (name: string) => ({
      model: name,
      capabilities: ['completion', 'tools'],
      contextLength: 131_072,
      thinking: { supported: false, values: [], default: null, mode: 'none' },
      supportsTools: true,
      supportsVision: false,
    }),
    getClient: () => {
      throw new Error('no model client in contract tests');
    },
  };
});

let api: ContractApp;
beforeAll(async () => {
  api = await bootContractApp();
});
afterAll(async () => {
  await api.close();
});
beforeEach(() => {
  model.prompts = [];
  model.read = null;
  model.gate = null;
});

const TEXT = 'code,price\nA-5,\nSECRET-MARKER,7\n';
const SHA = createHash('sha256').update(TEXT).digest('hex');
const FILE_ID = SHA.slice(0, 12);
const file = { type: 'upload', id: 'u1', name: 'stock.csv', source: { kind: 'text' }, text: TEXT };
const stored = { type: 'upload', id: 'u1', name: 'stock.csv', source: { kind: 'text' }, sha256: SHA, chars: 1, lines: 1 };

const newThread = async () =>
  (await request(api.app).post('/api/agent/threads').set(api.auth).send({})).body.id as string;

async function send(threadId: string, attachments: object[], extra: object = {}) {
  const res = await request(api.app)
    .post('/api/agent/run')
    .set(api.auth)
    .send({ threadId, model: 'm', message: { content: 'What is the price?', attachments }, ...extra });
  if (res.status < 300) await api.service.runs.wait(res.body.runId);
  return res;
}
const ledgerFile = (threadId: string) =>
  readFile(path.join(api.service.home(), 'sessions', threadId, 'ledger.jsonl'), 'utf8');

describe('an attached file', () => {
  it('is stored once, referenced in the ledger and the prompt, and read by the tool', async () => {
    const threadId = await newThread();
    model.read = FILE_ID;
    expect((await send(threadId, [file, { ...file, id: 'u2' }])).status).toBeLessThan(300);

    const [first, second] = model.prompts;
    expect(first?.tools).toContain('read_attachment');
    const sent = JSON.stringify(first?.messages);
    expect(sent).toContain(`file_id ${FILE_ID}`);
    expect(sent).not.toContain('SECRET-MARKER');
    expect(String(second?.messages.at(-1)?.content)).toBe('[lines 1–3 of 3]\n1\tcode,price\n2\tA-5,\n3\tSECRET-MARKER,7');

    const user = JSON.parse((await ledgerFile(threadId)).split('\n')[0] ?? '');
    expect(user.attachments[0]).toEqual({ ...stored, chars: TEXT.length, lines: 3 });
    expect(JSON.stringify(user)).not.toContain('SECRET-MARKER');
  });

  it('is sent again by reference after a rewind', async () => {
    const threadId = await newThread();
    await send(threadId, [file]);
    model.read = FILE_ID;
    model.prompts = [];
    const again = await send(threadId, [stored], { rewindThroughSeq: 0 });
    expect(again.status).toBeLessThan(300);
    expect(String(model.prompts[1]?.messages.at(-1)?.content)).toContain('SECRET-MARKER');
  });

  it('can be read again in a later message', async () => {
    const threadId = await newThread();
    await send(threadId, [file]);
    model.prompts = [];
    model.read = FILE_ID;
    await send(threadId, []);
    expect(String(model.prompts[1]?.messages.at(-1)?.content)).toContain('SECRET-MARKER');
  });

  it('waits with a message that is queued behind a running one', async () => {
    const threadId = await newThread();
    let open: () => void = () => undefined;
    model.gate = new Promise((resolve) => (open = resolve));
    const running = await request(api.app)
      .post('/api/agent/run').set(api.auth)
      .send({ threadId, model: 'm', message: { content: 'first' } });
    const queued = await request(api.app)
      .put(`/api/agent/threads/${threadId}/queue`).set(api.auth)
      .send({ model: 'm', message: { content: 'second', attachments: [file] } });
    expect(queued.status).toBe(200);
    open();
    await api.service.runs.wait(running.body.runId);
    await vi.waitFor(async () => {
      const users = (await ledgerFile(threadId)).split('\n').filter((line) => line.includes('"second"'));
      expect(JSON.parse(users[0] ?? '{}').attachments).toEqual([{ ...stored, chars: TEXT.length, lines: 3 }]);
    });
    await vi.waitFor(() => expect(api.service.runs.activeRun(threadId)).toBeUndefined());
  });

  it('is on disk inside its chat, and is gone when the chat is deleted', async () => {
    const threadId = await newThread();
    await send(threadId, [file]);
    const folder = path.join(api.service.home(), 'sessions', threadId);
    expect(await readFile(path.join(folder, 'blobs', SHA), 'utf8')).toBe(TEXT);
    await request(api.app).delete(`/api/agent/threads/${threadId}`).set(api.auth);
    await expect(access(folder)).rejects.toThrow();
  });

  it('can be read past the window when it is one long line', async () => {
    const text = `[${'1234567890,'.repeat(5_000)}"THE-END"]`;
    const sha = createHash('sha256').update(text).digest('hex');
    model.read = sha.slice(0, 12);
    await send(await newThread(), [{ ...file, name: 'one-line.json', text }]);
    const result = String(model.prompts[1]?.messages.at(-1)?.content);
    expect(result).not.toContain('THE-END');
    expect(result).toContain(`recall: sha256 ${sha}`);
    expect(model.prompts[1]?.tools).toContain('recall');
  });

  it('is refused by reference in a chat that does not have it', async () => {
    await send(await newThread(), [file]);
    const other = await send(await newThread(), [stored]);
    expect([other.status, other.body]).toEqual([400, { error: '"stock.csv" is not in this chat. Attach it again.' }]);
  });

  it('is refused when empty, too large, or too many', async () => {
    const threadId = await newThread();
    const error = async (attachments: object[]) => (await send(threadId, attachments)).body.error;
    expect(await error([{ ...file, text: ' \n' }])).toBe('"stock.csv" is empty');
    expect(await error([{ ...file, text: 'é'.repeat(500_000) }])).toBe('"stock.csv" has more than 1 MB of text');
    const big = { ...file, text: 'x'.repeat(900_000) };
    expect(await error([big, big, big])).toMatch(/more than 2 MB/);
    expect(await error(Array.from({ length: 7 }, () => file))).toBe('at most 6 files per message');
    expect(await error([{ ...file, source: { kind: 'pdf', pages: 2, ocrPages: [3] } }])).toBe('invalid file attachment');
  });

  it('costs a chat without files nothing', async () => {
    await send(await newThread(), []);
    expect(model.prompts[0]?.tools).not.toContain('read_attachment');
    expect(JSON.stringify(model.prompts[0]?.messages)).not.toContain('read_attachment');
  });
});
