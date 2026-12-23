/**
 * A server without a chat page (`--no-ui`): nobody can answer an approval, so
 * a command that needs one is refused and the run goes on to its answer.
 */
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import type * as AgentCore from '@agent/agent-core';
import request from 'supertest';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';

import { bootContractApp, type ContractApp } from './harness';

const OUTSIDE = 'node check.js /somewhere/else.txt';

vi.mock('@agent/agent-core', async (importOriginal) => ({
  ...(await importOriginal<typeof AgentCore>()),
  createStreamModelCall:
    () => async (_model: string, messages: Array<{ role: string }>) => {
      const usage = { promptTokens: 1_000, completionTokens: 20 };
      if (messages.some((message) => message.role === 'tool'))
        return { content: 'Done.', toolCalls: [], finishReason: 'stop', usage };
      const args = JSON.stringify({ command: OUTSIDE });
      return {
        content: '',
        toolCalls: [
          {
            id: 'c1',
            type: 'function',
            function: { name: 'run_terminal', arguments: args },
          },
        ],
        finishReason: 'tool_calls',
        usage,
      };
    },
  getOllamaModelConfig: async (model: string) => ({
    model,
    capabilities: ['completion', 'tools'],
    contextLength: 131_072,
    thinking: { supported: false, values: [], default: null, mode: 'none' },
    supportsTools: true,
    supportsVision: false,
  }),
}));

let api: ContractApp;
let folder: string;
beforeAll(async () => {
  api = await bootContractApp({}, {}, false);
  folder = await mkdtemp(path.join(os.tmpdir(), 'agent-no-approver-'));
});
afterAll(async () => {
  await api.close();
  await rm(folder, { recursive: true, force: true }).catch(() => undefined);
});

it('refuses a command that needs approval, says why, and finishes', async () => {
  const thread = await request(api.app)
    .post('/api/agent/threads')
    .set(api.auth)
    .send({ kind: 'workspace', workspaceRoot: folder, model: 'scripted' });
  const threadId = thread.body.id as string;
  const run = await request(api.app)
    .post('/api/agent/run')
    .set(api.auth)
    .send({ threadId, message: { content: 'Run the check.' } })
    .expect(200);

  const ledger = await vi.waitFor(async () => {
    const { body } = await request(api.app)
      .get(`/api/agent/threads/${threadId}/ledger`)
      .set(api.auth);
    expect(body.lastRun).toBeTruthy();
    return body;
  }, 10_000);
  expect(ledger.lastRun.status).toBe('completed');
  expect(JSON.stringify(ledger.messages)).toContain('Nobody can give it');

  const trace = await readFile(
    path.join(
      api.home,
      'sessions',
      threadId,
      'traces',
      `${run.body.runId}.jsonl`,
    ),
    'utf8',
  );
  const refusals = trace
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line))
    .filter((row) => row.kind === 'refusal');
  expect(refusals).toMatchObject([
    {
      ids: ['run_terminal'],
      reason: expect.stringContaining('/somewhere/else.txt'),
    },
  ]);
}, 20_000);
