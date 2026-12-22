/** A runner over a scripted child model, with every trace, brief and charge kept for the test. */
import { mkdtemp, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import type { ChatCompletionMessageParam } from 'openai/resources/chat/completions';

import {
  DEFAULT_CONTEXT_BUDGET,
  DEFAULT_HARNESS_FLAGS,
  type RunUsage,
  type SubagentSpec,
  type TraceEvent,
} from '@agent/agent-models';

import { RunManager } from '../../run/run-manager';

import type { ModelCallFn, SubagentParent } from '../../loop/types';

import { createSubagentRunner, type SubagentHost } from '../runner';

export const PROMPT_PER_CALL = 20_000;

export const REPORT_ONLY_TEXT = 'only `report` is available';

export type Seen = {
  messages: ChatCompletionMessageParam[];
  toolCount: number;
}[];

export function searcher(
  briefs: string[],
  promptPerCall: number,
  options: {
    batch?: number;
    cooperative?: boolean;
    longReport?: boolean;
    seen?: Seen;
  } = {},
): ModelCallFn {
  const batch = options.batch ?? 1;
  let n = 0;
  return async (_model, messages, tools) => {
    const list = messages as ChatCompletionMessageParam[];
    options.seen?.push({
      messages: [...list],
      toolCount: tools.definitions.length,
    });
    const brief = list.find((message) => message.role === 'user');
    if (n === 0 && typeof brief?.content === 'string')
      briefs.push(brief.content);
    n += 1;
    const usage = { promptTokens: promptPerCall, completionTokens: 10 };
    if (tools.definitions.length === 0) {
      return {
        content: 'Stopped at the limit. Found: nothing yet. Open: everything.',
        toolCalls: [],
        finishReason: 'stop',
        usage,
      };
    }
    const refused = list.some(
      (message) =>
        message.role === 'tool' &&
        typeof message.content === 'string' &&
        message.content.includes(REPORT_ONLY_TEXT),
    );
    if (options.cooperative && refused) {
      const args = {
        status: 'partial',
        summary: 'Searched the workspace; budget ran out.',
        findings: [
          { claim: 'a is exported', evidence: 'a.ts:1' },
          ...(options.longReport
            ? Array.from({ length: 120 }, (_, i) => ({
                claim: `finding ${i} ${'x'.repeat(100)}`,
                evidence: `f${i}.ts:1`,
              }))
            : []),
        ],
        openQuestions: ['where a is used'],
      };
      return {
        content: '',
        toolCalls: [
          {
            id: `r${n}`,
            type: 'function',
            function: { name: 'report', arguments: JSON.stringify(args) },
          },
        ],
        finishReason: 'tool_calls',
        usage,
      };
    }
    return {
      content: '',
      toolCalls: Array.from({ length: batch }, (_, i) => ({
        id: `g${n}-${i}`,
        type: 'function' as const,
        function: {
          name: 'glob',
          arguments: JSON.stringify({ pattern: `**/*${n}-${i}*` }),
        },
      })),
      finishReason: 'tool_calls',
      usage,
    };
  };
}

export async function harness(
  promptPerCall = PROMPT_PER_CALL,
  options: { batch?: number; cooperative?: boolean; longReport?: boolean } = {},
) {
  const seen: Seen = [];
  const root = await mkdtemp(path.join(os.tmpdir(), 'runner-'));
  await writeFile(path.join(root, 'a.ts'), 'export const a = 1;\n');
  const traces = new Map<string, TraceEvent[]>();
  const briefs: string[] = [];
  let threads = 0;
  const host: SubagentHost = {
    createThread: async () => ({ id: `child-${++threads}` }),
    childInfo: () => undefined,
    loadMessages: async () => [],
    append: async () => undefined,
    putBlob: async () => 'b'.repeat(64),
    readBlob: async () => '',
    writeLastRun: async () => undefined,
    modelFor: (_role, parentModel) => parentModel,
    modelCall: async () =>
      searcher(briefs, promptPerCall, { ...options, seen }),
    contextBudget: async () => DEFAULT_CONTEXT_BUDGET,
    agentsMd: async () => '',
    trace: (threadId) => {
      const list = traces.get(threadId) ?? [];
      traces.set(threadId, list);
      return (event) => list.push(event);
    },
  };
  const charged: RunUsage[] = [];
  const parent = (
    remainingPromptTokens?: number,
    parentEvents?: TraceEvent[],
    extra: Partial<SubagentParent> = {},
  ): SubagentParent => ({
    runId: 'parent-run',
    threadId: 'parent-thread',
    model: 'test-model',
    depth: 0,
    posture: 'agent',
    signal: new AbortController().signal,
    workspaceRoot: root,
    toolNames: ['glob', 'grep', 'read_file', 'recall'],
    contextBudget: DEFAULT_CONTEXT_BUDGET,
    flags: DEFAULT_HARNESS_FLAGS,
    ...(remainingPromptTokens !== undefined ? { remainingPromptTokens } : {}),
    forkMessages: () => [],
    webTrust: () => ({ urls: [], sources: [] }),
    chargeUsage: (usage) => charged.push(usage),
    ...(parentEvents
      ? {
          trace: (event: TraceEvent) => parentEvents.push(event),
          iteration: () => 1,
        }
      : {}),
    ...extra,
  });
  const spawn = createSubagentRunner({ runManager: new RunManager(), host });
  const run = (
    spec: Partial<SubagentSpec>,
    remaining?: number,
    parentEvents?: TraceEvent[],
    extra?: Partial<SubagentParent>,
  ) =>
    spawn(
      {
        profile: 'explore',
        objective: 'find things',
        scope: 'the workspace',
        ...spec,
      },
      parent(remaining, parentEvents, extra),
    );
  return { run, traces, briefs, charged, seen };
}

export const budgetOf = (events: TraceEvent[] | undefined) =>
  events?.find(
    (event): event is Extract<TraceEvent, { type: 'child_budget' }> =>
      event.type === 'child_budget',
  );

export const reportOnlyGuards = (events: TraceEvent[] | undefined) =>
  (events ?? [])
    .filter(
      (event): event is Extract<TraceEvent, { type: 'policy_decision' }> =>
        event.type === 'policy_decision',
    )
    .filter((event) => event.kind === 'guard')
    .flatMap((event) => event.ids)
    .filter((id) => id.startsWith('report_only:'));
