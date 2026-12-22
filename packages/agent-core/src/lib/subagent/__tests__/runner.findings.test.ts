/** What a child recorded and reported, as the parent run receives it. */
import { mkdtemp, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  DEFAULT_CONTEXT_BUDGET,
  DEFAULT_HARNESS_FLAGS,
  type TraceEvent,
} from '@agent/agent-models';

import { RunManager } from '../../run/run-manager';
import { TaskStateTracker } from '../../state/task-state';
import type { ModelCallFn, SubagentParent } from '../../loop/types';

import { createSubagentRunner, type SubagentHost } from '../runner';

describe('sub-agent findings reach the parent', () => {
  type Turn = Awaited<ReturnType<ModelCallFn>>;
  const usage = { promptTokens: 1_000, completionTokens: 10 };
  const calls = (
    n: number,
    list: Array<[string, Record<string, unknown>]>,
  ): Turn => ({
    content: '',
    toolCalls: list.map(([name, args], i) => ({
      id: `c${n}-${i}`,
      type: 'function' as const,
      function: { name, arguments: JSON.stringify(args) },
    })),
    finishReason: 'tool_calls',
    usage,
  });

  function scripted(
    script: Array<Array<[string, Record<string, unknown>]>>,
  ): ModelCallFn {
    let n = 0;
    return async (_model, _messages, tools) => {
      n += 1;
      if (tools.definitions.length === 0)
        return {
          content: 'Stopped early.',
          toolCalls: [],
          finishReason: 'stop',
          usage,
        };
      return calls(n, script[n - 1] ?? [['glob', { pattern: `**/*${n}*` }]]);
    };
  }

  async function delegate(model: ModelCallFn) {
    const root = await mkdtemp(path.join(os.tmpdir(), 'runner-findings-'));
    await writeFile(
      path.join(root, 'a.ts'),
      'export const a = 1;\nexport const b = 2;\n',
    );
    const host: SubagentHost = {
      createThread: async () => ({ id: 'child-1' }),
      childInfo: () => undefined,
      loadMessages: async () => [],
      append: async () => undefined,
      putBlob: async () => 'b'.repeat(64),
      readBlob: async () => '',
      writeLastRun: async () => undefined,
      modelFor: (_role, parentModel) => parentModel,
      modelCall: async () => model,
      contextBudget: async () => DEFAULT_CONTEXT_BUDGET,
      agentsMd: async () => '',
      trace: () => () => undefined,
    };
    const parentEvents: TraceEvent[] = [];
    const parent: SubagentParent = {
      runId: 'parent-run',
      threadId: 'parent-thread',
      model: 'test-model',
      depth: 0,
      posture: 'agent',
      signal: new AbortController().signal,
      workspaceRoot: root,
      toolNames: ['glob', 'grep', 'read_file', 'recall', 'record_finding'],
      contextBudget: DEFAULT_CONTEXT_BUDGET,
      flags: DEFAULT_HARNESS_FLAGS,
      forkMessages: () => [],
      webTrust: () => ({ urls: [], sources: [] }),
      chargeUsage: () => undefined,
      trace: (event) => parentEvents.push(event),
      iteration: () => 7,
    };
    const spawn = createSubagentRunner({ runManager: new RunManager(), host });
    const result = await spawn(
      {
        profile: 'explore',
        objective: 'find a and b',
        scope: 'a.ts',
        thoroughness: 'quick',
      },
      parent,
    );
    const merged = parentEvents.filter(
      (event): event is Extract<TraceEvent, { type: 'child_findings' }> =>
        event.type === 'child_findings',
    );
    return { result, merged };
  }

  it('builds the report from what the child recorded (checked) plus its report call, and merges it into the parent', async () => {
    const { result, merged } = await delegate(
      scripted([
        [
          [
            'record_finding',
            { claim: 'b is "export const b"', evidence: 'a.ts:9' },
          ],
          ['record_finding', { claim: 'a is a constant', evidence: 'a.ts:1' }],
        ],
        [
          [
            'report',
            {
              status: 'done',
              summary: 'Found a and b.',
              findings: [
                { claim: 'a is a constant', evidence: 'a.ts:1' },
                { claim: 'only in the report', evidence: 'a.ts:1' },
              ],
            },
          ],
        ],
      ]),
    );
    expect(result.reportStatus).toBe('done');
    expect(
      result.findings?.map((finding) => [
        finding.claim,
        finding.evidence,
        finding.verification,
      ]),
    ).toEqual([
      ['b is "export const b"', 'a.ts:2', 'corrected'],
      ['a is a constant', 'a.ts:1', 'verified'],
      ['only in the report', 'a.ts:1', 'skipped'],
    ]);
    expect(result.digest).toContain('b is "export const b" (a.ts:2)');
    expect(result.digest).not.toContain('…(cut');

    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({
      runId: 'parent-run',
      iteration: 7,
      subRunId: result.subRunId,
    });
    const parentState = new TaskStateTracker();
    for (const event of merged) parentState.apply(event);
    const snapshot = parentState.snapshot();
    expect(snapshot.evidence.findings.map((finding) => finding.claim)).toEqual(
      result.findings?.map((finding) => finding.claim),
    );
    expect(
      snapshot.evidence.findings.every(
        (finding) => finding.source === result.subRunId,
      ),
    ).toBe(true);
    expect(parentState.isCited('a.ts')).toBe(true);
    expect(snapshot.shape).toBe('research');
  });

  it('a child that stops without report still delivers what it recorded, as partial', async () => {
    const { result, merged } = await delegate(
      scripted([
        [['record_finding', { claim: 'a is a constant', evidence: 'a.ts:1' }]],
      ]),
    );
    expect(result.status).toBe('incomplete');
    expect(result.reportStatus).toBe('partial');
    expect(result.findings?.map((finding) => finding.claim)).toEqual([
      'a is a constant',
    ]);
    expect(result.digest).toContain('Status: partial');
    expect(merged[0]?.findings.map((finding) => finding.claim)).toEqual([
      'a is a constant',
    ]);
  });

  it('open questions make the work partial and become the parent gaps to check', async () => {
    const { result, merged } = await delegate(
      scripted([
        [
          [
            'report',
            {
              status: 'done',
              summary: 'Mostly found.',
              openQuestions: ['where b is used'],
            },
          ],
        ],
      ]),
    );
    expect(result.reportStatus).toBe('partial');
    expect(result.openQuestions).toEqual(['where b is used']);
    const parentState = new TaskStateTracker();
    for (const event of merged) parentState.apply(event);
    expect(parentState.snapshot().childGaps).toEqual(['where b is used']);
  });
});
