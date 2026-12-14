import { describe, expect, it } from 'vitest';
import type { ChatCompletionMessageParam } from 'openai/resources/chat/completions';

import { IMAGE_HEADER } from '../context/message-origin';
import { runLoop } from './loop';
import { createToolRegistry } from '../tools/registry';
import type { Tool } from '../tools/types';
import type { ModelCallFn } from './types';

const noop: Tool = {
  definition: {
    type: 'function',
    function: {
      name: 'noop',
      description: 'test',
      parameters: { type: 'object', properties: {} },
    },
  },
  guidance: { whenToUse: ['test'], whenNotToUse: ['never'], usage: ['call'] },
  execute: async () => 'ok',
};

function toolTurn(
  args: string,
): Awaited<ReturnType<ModelCallFn>> {
  return {
    content: '',
    toolCalls: [
      {
        id: crypto.randomUUID(),
        type: 'function',
        function: { name: 'noop', arguments: args },
      },
    ],
    finishReason: 'tool_calls',
  };
}

describe('runLoop limits', () => {
  it('treats reordered JSON args as the same repeated call', async () => {
    const tools = createToolRegistry([noop]);
    let calls = 0;
    const modelCall: ModelCallFn = async () => {
      calls += 1;
      if (calls <= 3) {
        const args =
          calls % 2 === 1
            ? '{"b":1,"a":2}'
            : '{"a":2,"b":1}';
        return toolTurn(args);
      }
      return { content: 'done', toolCalls: [], finishReason: 'stop' };
    };
    const messages: ChatCompletionMessageParam[] = [
      { role: 'user', content: 'go' },
    ];
    const result = await runLoop(modelCall, messages, tools, {
      model: 'test',
      mode: 'home',
      limits: {
        maxIterations: 8,
        maxToolCalls: 20,
        maxRepeatedToolCalls: 2,
        toolTimeoutMs: 5_000,
      },
    });
    expect(result.status).toBe('incomplete');
    expect(calls).toBeGreaterThan(3);
  });

  it('returns incomplete on a non-stop finish without tools', async () => {
    const tools = createToolRegistry([]);
    const modelCall: ModelCallFn = async () => ({
      content: 'truncated',
      toolCalls: [],
      finishReason: 'length',
    });
    const result = await runLoop(
      modelCall,
      [{ role: 'user', content: 'go' }],
      tools,
      {
        model: 'test',
          mode: 'home',
      },
    );
    expect(result.status).toBe('incomplete');
    expect(result.content).toBe('truncated');
    expect(result.limitReason).toMatch(/^limit\.finish:/);
  });

  it.each([
    // The scope (what the request covers) still has open todos: the run is held to it.
    { scoped: true, status: 'incomplete' },
    // No scope recorded: the harness cannot know which todos were asked for, so the answer stands.
    { scoped: false, status: 'completed' },
  ])('nudges once, then with scope=$scoped finishes $status while the plan has open todos', async ({ scoped, status }) => {
    const tools = createToolRegistry([]);
    const seen: string[] = [];
    const modelCall: ModelCallFn = async (_model, messages) => {
      const last = messages.at(-1);
      seen.push(typeof last?.content === 'string' ? last.content : '');
      return { content: 'working', toolCalls: [], finishReason: 'stop' };
    };
    const result = await runLoop(
      modelCall,
      [{ role: 'user', content: 'implement' }],
      tools,
      {
        model: 'test',
        mode: 'workspace',
        hasOpenPlanWork: () => true,
        isPlanScoped: () => scoped,
        limits: { maxIterations: 8, toolTimeoutMs: 5_000 },
      },
    );
    expect(result.status).toBe(status);
    expect(seen).toHaveLength(2);
    expect(seen[1]).toMatch(/Open todos remain/);
    if (scoped) expect(result.limitReason).toMatch(/^limit\.plan:/);
    else expect(result.limitReason).toBeUndefined();
  });

  it.each(['plan', 'ask'] as const)('does not hold a read-only %s run to open plan todos it cannot work on', async (posture) => {
    const tools = createToolRegistry([]);
    let calls = 0;
    const modelCall: ModelCallFn = async () => {
      calls += 1;
      return { content: 'Phase 1 is done; phases 2 to 4 are still open.', toolCalls: [], finishReason: 'stop' };
    };
    const result = await runLoop(modelCall, [{ role: 'user', content: 'is phase 1 done?' }], tools, {
      model: 'test',
      mode: 'workspace',
      posture,
      hasOpenPlanWork: () => true,
      limits: { maxIterations: 8, toolTimeoutMs: 5_000 },
    });
    expect(result.status).toBe('completed');
    expect(result.limitReason).toBeUndefined();
    // No nudge call: the answer stands.
    expect(calls).toBe(1);
  });

  it('halts edit_file stuck on same path with identical results despite varied args', async () => {
    const editFile: Tool = {
      definition: {
        type: 'function',
        function: {
          name: 'edit_file',
          description: 'test',
          parameters: {
            type: 'object',
            properties: {
              path: { type: 'string' },
              oldText: { type: 'string' },
              newText: { type: 'string' },
            },
          },
        },
      },
      guidance: {
        whenToUse: ['test'],
        whenNotToUse: ['never'],
        usage: ['call'],
      },
      execute: async () => 'edit_file failed: oldText not found',
    };
    const tools = createToolRegistry([editFile]);
    let calls = 0;
    const modelCall: ModelCallFn = async () => {
      calls += 1;
      if (calls <= 5) {
        return {
          content: '',
          toolCalls: [
            {
              id: `e${calls}`,
              type: 'function',
              function: {
                name: 'edit_file',
                arguments: JSON.stringify({
                  path: 'src/a.ts',
                  oldText: `old-${calls}`,
                  newText: `new-${calls}`,
                }),
              },
            },
          ],
          finishReason: 'tool_calls',
        };
      }
      return { content: 'done', toolCalls: [], finishReason: 'stop' };
    };
    const result = await runLoop(
      modelCall,
      [{ role: 'user', content: 'fix' }],
      tools,
      {
        model: 'test',
        mode: 'workspace',
        limits: {
          maxIterations: 20,
          maxToolCalls: 100,
          maxRepeatedToolCalls: 10,
          toolTimeoutMs: 5_000,
        },
      },
    );
    expect(result.status).toBe('incomplete');
    expect(result.limitReason).toMatch(/^limit\.outcome:/);
    expect(calls).toBeLessThan(5);
  });

  it('resets unknown-tool streak after a valid tool call', async () => {
    const tools = createToolRegistry([noop]);
    let calls = 0;
    const modelCall: ModelCallFn = async () => {
      calls += 1;
      if (calls === 1) {
        return {
          content: '',
          toolCalls: [
            {
              id: 'u1',
              type: 'function',
              function: { name: 'invented_a', arguments: '{}' },
            },
          ],
          finishReason: 'tool_calls',
        };
      }
      if (calls === 2) {
        return toolTurn('{}');
      }
      if (calls === 3) {
        return {
          content: '',
          toolCalls: [
            {
              id: 'u2',
              type: 'function',
              function: { name: 'invented_b', arguments: '{}' },
            },
          ],
          finishReason: 'tool_calls',
        };
      }
      return { content: 'done', toolCalls: [], finishReason: 'stop' };
    };
    const result = await runLoop(
      modelCall,
      [{ role: 'user', content: 'go' }],
      tools,
      {
        model: 'test',
        mode: 'home',
        limits: {
          maxIterations: 10,
          maxToolCalls: 20,
          maxRepeatedToolCalls: 5,
          toolTimeoutMs: 5_000,
        },
      },
    );
    expect(result.status).toBe('completed');
    expect(result.limitReason).toBeUndefined();
  });

  it('counts ./path and path as the same read_file storm bucket', async () => {
    const readFile: Tool = {
      definition: {
        type: 'function',
        function: {
          name: 'read_file',
          description: 'test',
          parameters: {
            type: 'object',
            properties: { path: { type: 'string' } },
          },
        },
      },
      guidance: {
        whenToUse: ['test'],
        whenNotToUse: ['never'],
        usage: ['call'],
      },
      risk: 'read',
      stage: 'read',
      execute: async () => 'file contents',
    };
    const tools = createToolRegistry([readFile]);
    let calls = 0;
    const modelCall: ModelCallFn = async () => {
      calls += 1;
      const pathArg = calls % 2 === 1 ? 'a.ts' : './a.ts';
      return {
        content: '',
        toolCalls: [
          {
            id: `r${calls}`,
            type: 'function',
            function: {
              name: 'read_file',
              arguments: JSON.stringify({ path: pathArg }),
            },
          },
        ],
        finishReason: 'tool_calls',
      };
    };
    const result = await runLoop(
      modelCall,
      [{ role: 'user', content: 'read' }],
      tools,
      {
        model: 'test',
        mode: 'workspace',
        limits: {
          maxIterations: 80,
          maxToolCalls: 200,
          maxRepeatedToolCalls: 200,
          toolTimeoutMs: 5_000,
        },
      },
    );
    expect(result.status).toBe('incomplete');
    expect(result.limitReason).toMatch(/^limit\.read_storm:/);
    // Shared bucket: 30 reads run, the next 30 are answered (the run goes
    // on), the 61st halts — not ~120 if ./a and a split.
    expect(calls).toBeGreaterThan(60);
    expect(calls).toBeLessThan(70);
  });

  it('labels max iterations with limit.iterations', async () => {
    const tools = createToolRegistry([noop]);
    let n = 0;
    const modelCall: ModelCallFn = async () => {
      n += 1;
      return {
        content: '',
        toolCalls: [
          {
            id: `i${n}`,
            type: 'function',
            function: {
              name: 'noop',
              arguments: JSON.stringify({ n }),
            },
          },
        ],
        finishReason: 'tool_calls',
      };
    };
    const result = await runLoop(
      modelCall,
      [{ role: 'user', content: 'go' }],
      tools,
      {
        model: 'test',
        mode: 'home',
        limits: {
          maxIterations: 2,
          maxToolCalls: 100,
          maxRepeatedToolCalls: 10,
          toolTimeoutMs: 5_000,
        },
      },
    );
    expect(result.status).toBe('incomplete');
    expect(result.limitReason).toMatch(/^limit\.iterations:/);
  });

  it('completes when open plan work is cleared after the nudge', async () => {
    const tools = createToolRegistry([]);
    let open = true;
    const modelCall: ModelCallFn = async (_model, messages) => {
      const last = messages.at(-1);
      if (
        typeof last?.content === 'string' &&
        last.content.includes('Open todos remain')
      ) {
        open = false;
      }
      return { content: 'done', toolCalls: [], finishReason: 'stop' };
    };
    const result = await runLoop(
      modelCall,
      [{ role: 'user', content: 'implement' }],
      tools,
      {
        model: 'test',
          mode: 'workspace',
        hasOpenPlanWork: () => open,
        limits: { maxIterations: 8, toolTimeoutMs: 5_000 },
      },
    );
    expect(result.status).toBe('completed');
  });
});

describe('repeated reads are answered, not fatal', () => {
  const read: Tool = { ...noop, definition: { ...noop.definition, function: { ...noop.definition.function, name: 'read_file' } }, stage: 'read', execute: async () => '[lines 1–1 of 1]\nx' };
  const edit: Tool = { ...noop, definition: { ...noop.definition, function: { ...noop.definition.function, name: 'edit_file' } }, stage: 'mutate', execute: async () => 'Patched a.ts' };
  const call = (name: string): Awaited<ReturnType<ModelCallFn>> => ({
    content: '',
    toolCalls: [{ id: crypto.randomUUID(), type: 'function', function: { name, arguments: '{"path":"a.ts"}' } }],
    finishReason: 'tool_calls',
  });

  async function run(script: string[]) {
    const results: string[] = [];
    const trace: { type: string; kind?: string; reason?: string }[] = [];
    let n = 0;
    const result = await runLoop(
      async () => (n < script.length ? call(script[n++]!) : { content: 'done', toolCalls: [], finishReason: 'stop' }),
      [{ role: 'user', content: 'go' }],
      createToolRegistry([read, edit]),
      {
        model: 'test',
        mode: 'workspace',
        limits: { maxIterations: 20, maxToolCalls: 20, maxRepeatedToolCalls: 2, toolTimeoutMs: 5_000 },
        trace: (event) => trace.push(event as never),
        onMessage: (record) => {
          if (record.role === 'tool') results.push(String(record.content));
        },
      },
    );
    return { result, results, trace };
  }

  it('answers a repeat past the limit and lets the run finish', async () => {
    const { result, results, trace } = await run(['read_file', 'read_file', 'read_file']);
    expect(result.status).toBe('completed');
    expect(results.at(-1)).toMatch(/^Not run again: this exact call already ran 2 time\(s\)/);
    expect(trace.some((event) => event.type === 'policy_decision' && event.kind === 'guard')).toBe(true);
  });

  it('still stops a model that keeps repeating past twice the limit', async () => {
    const { result } = await run(['read_file', 'read_file', 'read_file', 'read_file', 'read_file']);
    expect(result.status).toBe('incomplete');
    expect(result.limitReason).toMatch(/^limit\.repeat/);
  });

  it('a successful edit makes the next read a fresh call, not a repeat', async () => {
    const { result, results } = await run(['read_file', 'read_file', 'edit_file', 'read_file', 'read_file']);
    expect(result.status).toBe('completed');
    expect(results.filter((text) => text.startsWith('Not run again'))).toHaveLength(0);
  });
});

describe('a tool image in the live prompt', () => {
  const shot: Tool = {
    ...noop,
    definition: { ...noop.definition, function: { ...noop.definition.function, name: 'browser_take_screenshot' } },
    execute: async (_args, ctx) => {
      ctx.showImage?.('data:image/png;base64,c2hvdA==');
      return 'browser_take_screenshot: done.';
    },
  };
  const call = (id: string): Awaited<ReturnType<ModelCallFn>> => ({
    content: '',
    toolCalls: [{ id, type: 'function', function: { name: 'browser_take_screenshot', arguments: '{}' } }],
    finishReason: 'tool_calls',
  });

  it('follows the turn’s tool rows, is not written to the ledger, and is not the user’s message', async () => {
    const ledger: { role: string; content: unknown }[] = [];
    const prompts: ChatCompletionMessageParam[][] = [];
    let n = 0;
    const modelCall: ModelCallFn = async (_model, messages) => {
      prompts.push(messages.map((message) => ({ ...message })));
      n += 1;
      return n <= 2 ? call(`s${n}`) : { content: 'done', toolCalls: [], finishReason: 'stop' };
    };
    const result = await runLoop(modelCall, [{ role: 'user', content: 'look' }], createToolRegistry([shot]), {
      model: 'test',
      mode: 'home',
      supportsVision: true,
      limits: { maxIterations: 8, toolTimeoutMs: 5_000 },
      onMessage: (record) => {
        ledger.push(record);
      },
    });
    expect(result.status).toBe('completed');
    // The second call: the first screenshot is after the first turn's rows.
    const second = prompts[1] ?? [];
    expect(second.at(-1)?.role).toBe('user');
    expect(JSON.stringify(second.at(-1))).toContain(IMAGE_HEADER);
    expect(JSON.stringify(second.at(-1))).toContain('data:image/png;base64,c2hvdA');
    // The third call: two screenshots, the older one still there (under the cap).
    const third = prompts[2] ?? [];
    const images = third.filter((message) => JSON.stringify(message).includes('data:image/png'));
    expect(images).toHaveLength(2);
    // The ledger holds text rows only: no image, and no user row for it.
    expect(JSON.stringify(ledger)).not.toContain('data:image/png');
    expect(ledger.filter((record) => record.role === 'user')).toHaveLength(0);
  });

  it('is not shown to a model that cannot see images', async () => {
    const prompts: ChatCompletionMessageParam[][] = [];
    let n = 0;
    const modelCall: ModelCallFn = async (_model, messages) => {
      prompts.push(messages.map((message) => ({ ...message })));
      n += 1;
      return n <= 1 ? call('s1') : { content: 'done', toolCalls: [], finishReason: 'stop' };
    };
    await runLoop(modelCall, [{ role: 'user', content: 'look' }], createToolRegistry([shot]), {
      model: 'test',
      mode: 'home',
      supportsVision: false,
      limits: { maxIterations: 8, toolTimeoutMs: 5_000 },
    });
    expect(JSON.stringify(prompts[1])).not.toContain('data:image/png');
  });

  it('keeps a few screenshots live, then the oldest becomes a stub', async () => {
    const prompts: ChatCompletionMessageParam[][] = [];
    let n = 0;
    const modelCall: ModelCallFn = async (_model, messages) => {
      prompts.push(messages.map((message) => ({ ...message })));
      n += 1;
      return n <= 5 ? call(`s${n}`) : { content: 'done', toolCalls: [], finishReason: 'stop' };
    };
    await runLoop(modelCall, [{ role: 'user', content: 'look' }], createToolRegistry([shot]), {
      model: 'test',
      mode: 'home',
      supportsVision: true,
      limits: { maxIterations: 12, toolTimeoutMs: 5_000 },
    });
    const last = prompts[5] ?? [];
    const images = last.filter((message) => JSON.stringify(message).includes('data:image/png'));
    expect(images).toHaveLength(4);
    expect(JSON.stringify(last)).toContain('(stub) 1 screenshot omitted');
  });
});

describe('runLoop tool-call cap without a report tool', () => {
  it('a parent run halts at maxToolCalls mid-batch, with no report-only refusals', async () => {
    const tools = createToolRegistry([noop]);
    const results: string[] = [];
    const trace: { type: string; ids?: string[] }[] = [];
    const lastMessages: ChatCompletionMessageParam[][] = [];
    let n = 0;
    const modelCall: ModelCallFn = async (_model, messages, registry) => {
      lastMessages.push([...messages]);
      if (registry.definitions.length === 0) {
        return { content: 'handoff', toolCalls: [], finishReason: 'stop' };
      }
      n += 1;
      return {
        content: '',
        toolCalls: [0, 1, 2].map((i) => ({
          id: `c${n}-${i}`,
          type: 'function' as const,
          function: { name: 'noop', arguments: JSON.stringify({ n, i }) },
        })),
        finishReason: 'tool_calls',
      };
    };
    const result = await runLoop(modelCall, [{ role: 'user', content: 'go' }], tools, {
      model: 'test',
      mode: 'home',
      limits: { maxIterations: 20, maxToolCalls: 5, maxRepeatedToolCalls: 2, toolTimeoutMs: 5_000 },
      trace: (event) => trace.push(event as never),
      onMessage: (record) => {
        if (record.role === 'tool') results.push(String(record.content));
      },
    });
    expect(result.status).toBe('incomplete');
    expect(result.limitReason).toMatch(/^limit\.tools: max tool calls exceeded \(5\)/);
    expect(result.toolCalls).toBe(5);
    // Second turn: two calls run, the third trips the cap and is skipped.
    expect(n).toBe(2);
    expect(results.filter((text) => text.includes('Skipped: tool call limit reached'))).toHaveLength(1);
    expect(results.some((text) => text.includes('only `report` is available'))).toBe(false);
    expect(trace.some((event) => event.ids?.some((id) => id.startsWith('report_only:')))).toBe(false);
    // The parent keeps the plain handoff instruction.
    const instruction = String(lastMessages.at(-1)?.at(-1)?.content ?? '');
    expect(instruction).toContain('This run stopped at a limit; tools are off. If the request can be answered');
  });
});
