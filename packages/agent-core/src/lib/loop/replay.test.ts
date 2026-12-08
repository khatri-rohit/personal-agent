/**
 * Replay: scripted model runs whose trace lines, emitted events and durable
 * ledger rows are compared with file snapshots in `__replay__/`. A change to
 * loop.ts that alters any of them fails here; update the snapshots with
 * `vitest -u` only when the change is the point, and review their diff.
 */
import { describe, expect, it } from 'vitest';
import {
  ChoiceSkipped,
  contextBudgetForWindow,
  DEFAULT_CONTEXT_BUDGET,
  DEFAULT_HARNESS_FLAGS,
  type AgentEventWithoutSeq,
  type LedgerRecord,
  type ModelTurn,
  type PendingToolCall,
  type TraceEvent,
} from '@agent/agent-models';

import { runLoop } from './loop';
import { createToolRegistry } from '../tools/registry';
import { offer_choice } from '../tools/offer-choice';
import type { Tool } from '../tools/types';
import type { ModelCallFn, RunLoopConfig } from './types';

function tool(
  name: string,
  stage: Tool['stage'],
  execute: Tool['execute'],
): Tool {
  return {
    definition: {
      type: 'function',
      function: {
        name,
        description: name,
        parameters: { type: 'object', properties: {} },
      },
    },
    guidance: { whenToUse: ['test'], whenNotToUse: ['never'], usage: ['call'] },
    stage,
    execute,
  };
}

const read = tool(
  'read_file',
  'read',
  async (args) => `contents of ${String(args.path)}`,
);
const hugeRead = tool(
  'read_file',
  'read',
  async (args) => `${String(args.path)}:\n${'x'.repeat(8_000)}`,
);
const edit = tool(
  'edit_file',
  'mutate',
  async (args) => `Patched ${String(args.path)}`,
);
/** A check that passes, classified like the real run_terminal (exit code from line 2). */
const passingCheck: Tool = {
  ...tool(
    'run_terminal',
    'exec',
    async () => 'cwd: /w\nexit 0\nall tests passed',
  ),
  classify: (result) => {
    const exit = /^exit (\d+)$/.exec(result.split('\n', 2)[1] ?? '');
    return exit
      ? { outcome: 'ok', exitCode: Number(exit[1]) }
      : { outcome: 'error' };
  },
};

function call(
  id: string,
  name: string,
  args: Record<string, unknown> = {},
): PendingToolCall {
  return {
    id,
    type: 'function',
    function: { name, arguments: JSON.stringify(args) },
  };
}

function turn(toolCalls: PendingToolCall[], promptTokens = 1_000): ModelTurn {
  return {
    content: '',
    toolCalls,
    finishReason: 'tool_calls',
    usage: { promptTokens, completionTokens: 20 },
  };
}

function answer(content: string, promptTokens = 1_000): ModelTurn {
  return {
    content,
    toolCalls: [],
    finishReason: 'stop',
    usage: { promptTokens, completionTokens: 20 },
  };
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;

/** Drop what changes between runs (time, durations, random ids) so the snapshot is the behaviour. */
function normalise(value: unknown): unknown {
  return JSON.parse(
    JSON.stringify(value, (key, field) => {
      if (key === 'ts' || key === 'startedAt' || key === 'finishedAt')
        return undefined;
      if (
        key === 'durationMs' ||
        key === 'runDurationMs' ||
        key === 'latencyMs'
      )
        return 0;
      if (typeof field === 'string') return field.replace(UUID, '<id>');
      return field;
    }),
  );
}

async function replay(
  script: (call: number) => ModelTurn,
  tools: Tool[],
  config: Partial<RunLoopConfig> = {},
): Promise<unknown> {
  const trace: TraceEvent[] = [];
  const events: AgentEventWithoutSeq[] = [];
  const ledger: LedgerRecord[] = [];
  // Exactly what each model call saw, so a change to prompt order or nudge text fails too.
  const prompts: unknown[] = [];
  let calls = 0;
  const modelCall: ModelCallFn = async (_model, messages) => {
    prompts.push(structuredClone(messages));
    return script(++calls);
  };
  let result: unknown;
  try {
    result = await runLoop(
      modelCall,
      [{ role: 'user', content: 'do the task' }],
      createToolRegistry(tools),
      {
        model: 'replay',
        mode: 'workspace',
        runId: 'replay-run',
        limits: { maxIterations: 12, toolTimeoutMs: 5_000 },
        trace: (event) => trace.push(event),
        emit: (event) => events.push(event),
        onMessage: (record) => {
          ledger.push(record);
        },
        ...config,
      },
    );
  } catch (error) {
    result = { threw: error instanceof Error ? error.message : String(error) };
  }
  return normalise({ result, trace, events, ledger, prompts });
}

describe('loop replay', () => {
  it('plain answer', async () => {
    const out = await replay(() => answer('All done.'), []);
    await expect(JSON.stringify(out, null, 2)).toMatchFileSnapshot(
      './__replay__/plain-answer.json',
    );
  });

  it('parallel reads, then an edit, then an answer', async () => {
    const out = await replay(
      (n) =>
        n === 1
          ? turn([
              call('r1', 'read_file', { path: 'a.ts' }),
              call('r2', 'read_file', { path: 'b.ts' }),
            ])
          : n === 2
            ? turn([call('e1', 'edit_file', { path: 'a.ts' })])
            : answer('Edited a.ts.'),
      [read, edit],
    );
    await expect(JSON.stringify(out, null, 2)).toMatchFileSnapshot(
      './__replay__/reads-then-edit.json',
    );
  });

  it('an unchecked answer nudges once; an honest unverified report ends the run', async () => {
    const out = await replay(
      (n) =>
        n === 1
          ? turn([call('e1', 'edit_file', { path: 'a.ts' })])
          : n === 2
            ? answer('Edited a.ts.')
            : answer('Edited a.ts. Not verified.'),
      [edit, passingCheck],
    );
    await expect(JSON.stringify(out, null, 2)).toMatchFileSnapshot(
      './__replay__/unchecked-answer.json',
    );
  });

  it('a second unchecked claim is rewritten with tools off', async () => {
    const out = await replay(
      (n) =>
        n === 1
          ? turn([call('e1', 'edit_file', { path: 'a.ts' })])
          : answer('Fixed.'),
      [edit, passingCheck],
    );
    await expect(JSON.stringify(out, null, 2)).toMatchFileSnapshot(
      './__replay__/unchecked-rewrite.json',
    );
  });

  it('a red check cannot end as success; admitting the failure ends the run', async () => {
    const failingCheck: Tool = {
      ...tool('run_terminal', 'exec', async () => 'cwd: /w\nexit 1\nFAIL'),
      classify: (result) => {
        const exit = /^exit (\d+)$/.exec(result.split('\n', 2)[1] ?? '');
        return exit
          ? { outcome: 'ok', exitCode: Number(exit[1]) }
          : { outcome: 'error' };
      },
    };
    const out = await replay(
      (n) =>
        n === 1
          ? turn([call('e1', 'edit_file', { path: 'a.ts' })])
          : n === 2
            ? turn([call('t1', 'run_terminal', { command: 'npm test' })])
            : n === 3
              ? answer('Fixed.')
              : answer('The tests still fail.'),
      [edit, failingCheck],
    );
    await expect(JSON.stringify(out, null, 2)).toMatchFileSnapshot(
      './__replay__/failed-check-answer.json',
    );
  });

  it('token limit stop with its handoff', async () => {
    const out = await replay(
      (n) =>
        n <= 3
          ? turn([call(`r${n}`, 'read_file', { path: `f${n}.ts` })], 4_000)
          : answer('Handoff: read f1–f3.', 4_000),
      [read],
      {
        limits: {
          maxIterations: 12,
          maxPromptTokens: 10_000,
          toolTimeoutMs: 5_000,
        },
      },
    );
    await expect(JSON.stringify(out, null, 2)).toMatchFileSnapshot(
      './__replay__/token-limit.json',
    );
  });

  it('forced compaction at the hard cap', async () => {
    const out = await replay(
      (n) =>
        n === 1
          ? turn([call('r1', 'read_file', { path: 'big1.ts' })])
          : n === 2
            ? turn([call('e1', 'edit_file', { path: 'big1.ts' })])
            : n === 3
              ? turn([call('t1', 'run_terminal', { command: 'npm test' })])
              : n <= 9
                ? turn([call(`r${n}`, 'read_file', { path: `big${n}.ts` })])
                : answer('Done. npm test passes.'),
      [hugeRead, edit, passingCheck],
      {
        // A 32k window puts the hard cap (min(90% of the window, the input
        // budget) = 12k tokens) within reach of a few reads: past it the run
        // folds its oldest steps into one recap and continues with the same
        // id. The summary call's scripted reply is not in the sectioned
        // shape, so the extractive recap is what runs.
        contextBudget: contextBudgetForWindow(32_000, {
          ...DEFAULT_CONTEXT_BUDGET,
          inRunKeepToolResults: 2,
        }),
      },
    );
    await expect(JSON.stringify(out, null, 2)).toMatchFileSnapshot(
      './__replay__/hard-cap.json',
    );
  });

  it('eviction of old tool results', async () => {
    const out = await replay(
      (n) =>
        n <= 6
          ? turn([call(`r${n}`, 'read_file', { path: `big${n}.ts` })])
          : answer('Read them all.'),
      [hugeRead],
      {
        // Size-based eviction lives under the window guard (on here): past
        // it, the least recently touched results leave as (evicted) cards in
        // one pass, newest steps pinned.
        flags: { ...DEFAULT_HARNESS_FLAGS, windowGuard: true },
        contextBudget: contextBudgetForWindow(32_000),
      },
    );
    await expect(JSON.stringify(out, null, 2)).toMatchFileSnapshot(
      './__replay__/eviction.json',
    );
  });

  it('a re-read past the run budget is served once, then carded', async () => {
    // Scripted by what actually ran, not by call number: the hard cap's
    // summary call is a model call too and would otherwise eat a slot.
    const readPaths: string[] = [];
    const trackingRead = tool('read_file', 'read', async (args) => {
      const path = String(args.path);
      readPaths.push(path);
      return `${path}:\n${'x'.repeat(8_000)}`;
    });
    const next = (): ModelTurn => {
      if (readPaths.length < 7) {
        const n = readPaths.length + 1;
        return turn([call(`r${n}`, 'read_file', { path: `big${n}.ts` })]);
      }
      const rereads = readPaths.length - 7;
      if (rereads < 4) {
        const n = rereads + 1;
        return turn([call(`a${n}`, 'read_file', { path: `big${n}.ts` })]);
      }
      return answer('Done.');
    };
    const out = await replay(() => next(), [trackingRead], {
      // Seven ~2k-token reads cross this 32k window's hard cap (12k
      // tokens), and the forced compaction folds the oldest steps, so the
      // re-reads of big1–big4 are restores. The budget (a tenth of the
      // window: 12,800 chars) holds one ~8k-char re-read: a1 stays
      // resident; a2–a4 are served once with the ephemeral note, and the
      // free boundary pass cards each after the model has seen it (a2 at
      // the boundary after a3's turn, a3 after a4's; a4 would need one
      // more turn). The window guard stays off: it would defer the
      // re-reads as window cards before the model ever saw them.
      limits: { maxIterations: 20, toolTimeoutMs: 5_000 },
      contextBudget: contextBudgetForWindow(32_000, {
        ...DEFAULT_CONTEXT_BUDGET,
        inRunKeepToolResults: 2,
      }),
    });
    await expect(JSON.stringify(out, null, 2)).toMatchFileSnapshot(
      './__replay__/reread-budget.json',
    );
  });

  it('cancel in the middle of a batch', async () => {
    const controller = new AbortController();
    const cancelling = tool('edit_file', 'mutate', async (args) => {
      controller.abort();
      return `Patched ${String(args.path)}`;
    });
    const out = await replay(
      (n) =>
        n === 1
          ? turn([
              call('e1', 'edit_file', { path: 'a.ts' }),
              call('e2', 'edit_file', { path: 'b.ts' }),
            ])
          : answer('unreachable'),
      [cancelling],
      { signal: controller.signal },
    );
    await expect(JSON.stringify(out, null, 2)).toMatchFileSnapshot(
      './__replay__/cancel-mid-batch.json',
    );
  });

  it('skipped choice ends with a summary', async () => {
    const out = await replay(
      (n) =>
        n === 1
          ? turn([
              call('c1', 'offer_choice', {
                question: 'Which approach?',
                options: [
                  { id: 'a', label: 'Approach A' },
                  { id: 'b', label: 'Approach B' },
                ],
              }),
              call('s1', 'later', {}),
            ])
          : answer('Open question: A or B. I recommend A.'),
      [offer_choice, tool('later', 'subagent', async () => 'ran')],
      {
        offerChoice: async () => {
          throw new ChoiceSkipped();
        },
      },
    );
    await expect(JSON.stringify(out, null, 2)).toMatchFileSnapshot(
      './__replay__/choice-skipped.json',
    );
  });
});
