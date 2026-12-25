/**
 * What a run leaves behind when it does not end well, and what the next run
 * makes of it. The rows go through the same shape the host stores.
 */
import { describe, expect, it } from 'vitest';
import type {
  CarriedCheck,
  LedgerAppendMeta,
  LedgerEnvelope,
  LedgerRecord,
  ModelTurn,
  PendingToolCall,
} from '@agent/agent-models';

import { carriedCheck } from '../../context/carried-check';
import { createToolRegistry } from '../../tools/registry';
import { EDIT_FILE_TRAITS, READ_FILE_TRAITS, RUN_TERMINAL_TRAITS } from '../../tools/traits';
import type { Tool } from '../../tools/types';
import { runLoop } from '../loop';
import type { ModelCallFn, RunLoopConfig } from '../types';

function tool(name: string, rest: Partial<Tool> & Pick<Tool, 'execute'>): Tool {
  return {
    definition: { type: 'function', function: { name, description: name, parameters: { type: 'object', properties: {} } } },
    guidance: { whenToUse: ['test'], whenNotToUse: ['never'], usage: ['call'] },
    ...rest,
  };
}

const edit = (execute: Tool['execute'] = async () => 'Patched a.ts') =>
  tool('edit_file', { risk: 'write', stage: 'mutate', traits: EDIT_FILE_TRAITS, execute });
const terminal = (execute: Tool['execute']) =>
  tool('run_terminal', {
    risk: 'exec',
    stage: 'exec',
    ownsTimeout: true,
    traits: RUN_TERMINAL_TRAITS,
    classify: (result) => {
      const exit = /^exit (\d+)$/.exec(result.split('\n', 2)[1] ?? '');
      return exit ? { outcome: 'ok', exitCode: Number(exit[1]) } : { outcome: 'error' };
    },
    execute,
  });
const check = (code: number) => terminal(async () => `cwd: /w\nexit ${code}\n`);
const never = () => new Promise<string>(() => undefined);

const call = (id: string, name: string, args: Record<string, unknown>): PendingToolCall => ({
  id,
  type: 'function',
  function: { name, arguments: JSON.stringify(args) },
});
const usage = { promptTokens: 100, completionTokens: 10 };
const calls = (...toolCalls: PendingToolCall[]): ModelTurn => ({ content: '', toolCalls, finishReason: 'tool_calls', usage });
const says = (content: string): ModelTurn => ({ content, toolCalls: [], finishReason: 'stop', usage });

async function run(script: ModelTurn[], tools: Tool[], config: Partial<RunLoopConfig> = {}) {
  const rows: LedgerEnvelope[] = [];
  const prompts: string[] = [];
  let at = 0;
  const model: ModelCallFn = async (_model, messages) => {
    prompts.push(messages.map((message) => String(message.content ?? '')).join('\n'));
    return script[at++] ?? says('Handoff.');
  };
  const result = await runLoop(model, [{ role: 'user', content: 'do it' }], createToolRegistry(tools), {
    model: 'scripted',
    mode: 'workspace',
    trace: () => undefined,
    onMessage: (record: LedgerRecord, meta?: LedgerAppendMeta) => {
      rows.push({
        v: 1,
        seq: rows.length + 1,
        ts: '',
        threadId: 't',
        runId: 'r',
        record,
        ...(meta?.toolOutcome ? { toolOutcome: meta.toolOutcome } : {}),
      });
    },
    ...config,
  });
  return { result, rows, prompts, calls: at };
}

const outcomeOf = (rows: LedgerEnvelope[], id: string) =>
  rows.find(({ record }) => record.role === 'tool' && record.tool_call_id === id);

describe('a cancelled call', () => {
  const cancelDuring = (tools: Tool[], script: ModelTurn[], config: Partial<RunLoopConfig> = {}) => {
    const stop = new AbortController();
    setTimeout(() => stop.abort(new Error('Run cancelled')), 30);
    return run(script, tools, { signal: stop.signal, ...config });
  };

  it('that was at work says nobody knows what it did; the ones after it never ran', async () => {
    const { rows } = await cancelDuring(
      [terminal(never), edit()],
      [calls(call('c1', 'run_terminal', { command: 'npm install' }), call('c2', 'edit_file', { path: 'a.ts' }))],
    );
    expect(outcomeOf(rows, 'c1')?.toolOutcome).toBe('unknown');
    expect(outcomeOf(rows, 'c1')?.record.content).toMatch(/^No result: .*not known/);
    expect(outcomeOf(rows, 'c2')?.toolOutcome).toBe('skipped');
  });

  it('that only waited for the user, or only read, never ran', async () => {
    const asks = terminal(async (_args, ctx) => {
      await ctx.requestApproval?.({ command: 'npm publish', kind: 'command', asks: [], options: [] });
      return 'cwd: /w\nexit 0\n';
    });
    const waiting = await cancelDuring([asks], [calls(call('c1', 'run_terminal', { command: 'npm publish' }))], {
      requestApproval: () => new Promise(() => undefined),
    });
    expect(outcomeOf(waiting.rows, 'c1')?.toolOutcome).toBe('skipped');

    const read = tool('read_file', { risk: 'read', stage: 'read', traits: READ_FILE_TRAITS, execute: never });
    const reading = await cancelDuring([read], [calls(call('c1', 'read_file', { path: 'a.ts' }))]);
    expect(outcomeOf(reading.rows, 'c1')?.toolOutcome).toBe('skipped');
  });
});

it('an edit that did not answer in time may still land, so it counts as unchecked', async () => {
  const { rows, result } = await run(
    [calls(call('c1', 'edit_file', { path: 'a.ts' })), says('Stopped there.')],
    [edit(never)],
    { limits: { toolTimeoutMs: 20 } },
  );
  expect(outcomeOf(rows, 'c1')?.toolOutcome).toBe('unknown');
  expect(result.task?.evidence).toMatchObject({ uncheckedFiles: ['a.ts'], failedEdits: 0 });
});

describe('the run after one that stopped early', () => {
  /** Edits, then stops at a limit before any check. */
  async function stopped(...steps: ModelTurn[]): Promise<LedgerEnvelope[]> {
    const { rows, result } = await run(steps, [edit(), check(1)], { limits: { maxIterations: steps.length } });
    expect(result.status).toBe('incomplete');
    return rows;
  }
  const editing = calls(call('e1', 'edit_file', { path: 'a.ts' }));
  const checking = calls(call('k1', 'run_terminal', { command: 'npm test' }));
  const next = (left: CarriedCheck | null, script: ModelTurn[]) =>
    run(script, [edit(), check(0)], left ? { carriedCheck: left } : {});

  it('is told of the unchecked edits, and may not call them fixed without a check', async () => {
    const left = carriedCheck(await stopped(editing));
    expect(left).toEqual({ state: 'unchecked', files: ['a.ts'] });

    const claimed = await next(left, [says('It is fixed.'), says('Not verified: no check ran.')]);
    expect(claimed.prompts[0]).toContain('Edits of an earlier run (a.ts) have no check yet');
    expect(claimed.calls).toBe(2);
    expect(claimed.prompts[1]).toContain('since the edits of an earlier run');

    const checked = await next(left, [checking, says('It is fixed.')]);
    expect(checked.calls).toBe(2);
  });

  it('does not blame the earlier run for an edit of its own that was cut off', async () => {
    const left = carriedCheck(await stopped(editing));
    const { prompts } = await run(
      [calls(call('n1', 'edit_file', { path: 'b.ts' })), says('Stopped there.')],
      [edit(never), check(0)],
      { ...(left ? { carriedCheck: left } : {}), limits: { toolTimeoutMs: 20 } },
    );
    expect(prompts[0]).toContain('Edits of an earlier run (a.ts)');
    expect(prompts[1]).not.toContain('Edits of an earlier run');
    expect(prompts[1]).toContain('Edits since an earlier run have no check yet');
  });

  it('is told of a check that failed after the edits', async () => {
    const left = carriedCheck(await stopped(editing, checking));
    expect(left).toMatchObject({ state: 'failed', check: { command: 'npm test', exitCode: 1 } });
    expect((await next(left, [says('It is fixed.'), says('npm test is still failing.')])).calls).toBe(2);
  });

  it('is told of an edit the process ended in, which has no row at all', async () => {
    const rows = await stopped(editing);
    const crashed = rows.filter(({ record }) => record.role === 'assistant' && record.tool_calls?.length);
    expect(carriedCheck(crashed)).toEqual({ state: 'unchecked', files: ['a.ts'] });
  });

  it('hears nothing when a check passed, or nothing was edited', async () => {
    const passed = await run([editing, checking, says('Done.')], [edit(), check(0)]);
    expect(carriedCheck(passed.rows)).toBeNull();
    const looked = await run([checking, says('It fails.')], [check(1)]);
    expect(carriedCheck(looked.rows)).toBeNull();
    expect((await next(null, [says('It is fixed.')])).calls).toBe(1);
  });
});
