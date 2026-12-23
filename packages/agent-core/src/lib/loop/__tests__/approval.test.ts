import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';

import type { ApprovalRequest, TraceEvent } from '@agent/agent-models';

import { createToolRegistry } from '../../tools/registry';
import { runTerminalTool } from '../../tools/workspace/run_terminal';
import { runLoop } from '../loop';
import type { ModelCallFn } from '../types';

let workspaceRoot: string;
beforeAll(async () => {
  workspaceRoot = await mkdtemp(path.join(os.tmpdir(), 'approval-'));
});
afterAll(() => rm(workspaceRoot, { recursive: true, force: true }));

const usage = { promptTokens: 100, completionTokens: 10 };

/** Runs `command` once, then answers. */
function modelThatRuns(command: string): ModelCallFn {
  return async (_model, messages) =>
    messages.some((message) => message.role === 'tool')
      ? { content: 'Done.', toolCalls: [], finishReason: 'stop', usage }
      : {
          content: '',
          toolCalls: [
            {
              id: 'c1',
              type: 'function',
              function: {
                name: 'run_terminal',
                arguments: JSON.stringify({ command }),
              },
            },
          ],
          finishReason: 'tool_calls',
          usage,
        };
}

it('asks with every reason and what an answer covers, and records the answer and the wait', async () => {
  const asked: ApprovalRequest[] = [];
  const trace: TraceEvent[] = [];
  await runLoop(
    modelThatRuns('git push && ls ../other'),
    [{ role: 'user', content: 'push it' }],
    createToolRegistry([runTerminalTool]),
    {
      model: 'scripted',
      mode: 'workspace',
      workspaceRoot,
      trace: (event) => trace.push(event),
      requestApproval: async (request) => {
        asked.push(request);
        await new Promise((resolve) => setTimeout(resolve, 60));
        return { action: 'deny' };
      },
    },
  );

  expect(asked).toMatchObject([
    {
      command: 'git push && ls ../other',
      asks: [
        {
          reason: 'it pushes to a remote repository',
          grant: { kind: 'command', tokens: ['git', 'push'] },
        },
        {
          reason: expect.stringContaining('../other'),
          grant: { kind: 'path' },
        },
      ],
      options: [{ id: 'deny' }, { id: 'allow-once' }, { id: 'allow-session' }],
    },
  ]);
  const [row, ...others] = trace.filter(
    (event) => event.type === 'policy_decision' && event.kind === 'approval',
  );
  expect(others).toEqual([]);
  expect(row).toMatchObject({
    ids: ['command:deny'],
    reason: expect.stringContaining('it pushes to a remote repository'),
  });
  expect(
    row?.type === 'policy_decision' ? row.inputs?.waitedMs : 0,
  ).toBeGreaterThanOrEqual(50);
});
