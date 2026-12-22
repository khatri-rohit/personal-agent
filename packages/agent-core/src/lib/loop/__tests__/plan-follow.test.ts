/** Runs the loop with a scripted model and the real plan tools: what the model is sent about its plan, and how the run ends. */
import { describe, expect, it } from 'vitest';

import {
  DEFAULT_HARNESS_FLAGS,
  type HarnessFlags,
  type PendingToolCall,
  type RunPosture,
  type SubagentSpec,
  type ThreadPlan,
} from '@agent/agent-models';

import { CARD_HEADER } from '../../context/message-origin';
import { createDelegateTool } from '../../tools/delegate';
import { createInMemoryPlanStore, createPlanTools } from '../../tools/plan';
import { createToolRegistry } from '../../tools/registry';
import type { Tool } from '../../tools/types';
import { listSubagentProfiles } from '../../agents/profiles';
import { runLoop } from '../loop';
import type { ModelCallFn, SubagentParent } from '../types';

const edit: Tool = {
  definition: {
    type: 'function',
    function: {
      name: 'edit_file',
      description: 'edit',
      parameters: { type: 'object', properties: {} },
    },
  },
  guidance: { whenToUse: ['x'], whenNotToUse: ['y'], usage: ['z'] },
  stage: 'mutate',
  execute: async (args) => `Patched ${String(args.path)}`,
};

type Step = Array<[tool: string, args: Record<string, unknown>]> | string;

const LIST: Step = [
  ['plan', { action: 'set_goal', text: 'One session check' }],
  ['plan', { action: 'decide', text: 'Keep the cookie name' }],
  [
    'todo',
    {
      merge: false,
      todos: [
        { content: 'Move the check', status: 'in_progress' },
        { content: 'Update the callers' },
        { content: 'npm test passes' },
      ],
    },
  ],
];
const editing = (n: number): Step => [['edit_file', { path: `src/${n}.ts` }]];

async function run(
  script: Step[],
  options: {
    flags?: Partial<HarnessFlags>;
    posture?: RunPosture;
    left?: (plan: ThreadPlan) => ThreadPlan;
  } = {},
) {
  const store = createInMemoryPlanStore('t1');
  if (options.left) await store.write(options.left(await store.read()));
  const cards: string[] = [];
  const notes: string[] = [];
  const delegated: SubagentParent[] = [];
  let calls = 0;
  const model: ModelCallFn = async (_model, messages) => {
    const texts = messages.map((message) => String(message.content ?? ''));
    cards.push(
      texts.filter((text) => text.startsWith(CARD_HEADER)).at(-1) ?? '',
    );
    notes.push(
      texts.filter((text) => /Open todos remain/.test(text)).at(-1) ?? '',
    );
    const step = script[calls++] ?? 'Done.';
    if (typeof step === 'string')
      return { content: step, toolCalls: [], finishReason: 'stop' };
    const toolCalls = step.map(([name, args], i): PendingToolCall => ({
      id: `c${calls}-${i}`,
      type: 'function',
      function: { name, arguments: JSON.stringify(args) },
    }));
    return { content: '', toolCalls, finishReason: 'tool_calls' };
  };
  const result = await runLoop(
    model,
    [{ role: 'user', content: 'Check the session in one place' }],
    createToolRegistry([
      edit,
      createDelegateTool(listSubagentProfiles()),
      ...createPlanTools(store),
    ]),
    {
      model: 'test',
      mode: 'workspace',
      posture: options.posture ?? 'agent',
      flags: { ...DEFAULT_HARNESS_FLAGS, stopCheck: false, ...options.flags },
      limits: { maxIterations: 20, toolTimeoutMs: 5_000 },
      readPlan: () => store.read(),
      trace: () => undefined,
      subagents: async (spec: SubagentSpec, parent) => {
        delegated.push(parent);
        return {
          subRunId: 'child',
          subThreadId: '',
          profile: spec.profile,
          status: 'completed',
          digest: 'No issues.',
          iterations: 1,
          toolCalls: 0,
          usage: {
            own: {
              promptTokens: 0,
              completionTokens: 0,
              calls: 0,
              estimatedCalls: 0,
            },
            children: {
              promptTokens: 0,
              completionTokens: 0,
              calls: 0,
              estimatedCalls: 0,
            },
          },
        };
      },
    },
  );
  return { cards, notes, calls, delegated, result, plan: await store.read() };
}

describe('the plan at the end of the prompt', () => {
  it('has the goal and the current step on every call', async () => {
    const { cards } = await run([LIST, editing(1), editing(2), 'Done.']);
    for (const card of cards.slice(1, 3)) {
      expect(card).toContain('Goal: One session check');
      expect(card).toContain('Now: step 1 of 3, Move the check (t1)');
    }
  });

  it('repeats the open steps and the decisions every five steps, not before', async () => {
    const { cards } = await run([LIST, ...[1, 2, 3, 4, 5, 6].map(editing)]);
    const repeated = cards.map((card) =>
      card.includes('Open step: Update the callers'),
    );
    // Written in step 1, so its result is still fresh until step 7.
    expect(repeated.slice(0, 7)).toEqual([
      false,
      false,
      false,
      false,
      false,
      false,
      true,
    ]);
    expect(cards[6]).toContain('Decided: Keep the cookie name');
  });

  it('asks for an update after three edits, until one comes', async () => {
    const stale = /edits since the steps were last updated/;
    const { cards } = await run([
      LIST,
      ...[1, 2, 3].map(editing),
      [['todo', { done: ['t1'], start: 't2' }]],
      editing(4),
    ]);
    expect(cards[3]).not.toMatch(stale);
    expect(cards[4]).toMatch(stale);
    expect(cards[5]).not.toMatch(stale);
    expect(cards[5]).toContain('Now: step 2 of 3, Update the callers (t2)');
  });

  it('follows open steps an earlier request left, and says where they come from', async () => {
    const left = (plan: ThreadPlan): ThreadPlan => ({
      ...plan,
      todos: [{ id: 't1', content: 'Old step', status: 'pending' }],
    });
    const { cards } = await run([1, 2, 3, 4, 5].map(editing), { left });
    expect(cards[0]).toContain('Next: step 1 of 1, Old step (t1)');
    expect(cards[5]).toContain('from an earlier request');
  });

  it('says nothing about a finished plan, in Ask, or when switched off', async () => {
    const finished = (plan: ThreadPlan): ThreadPlan => ({
      ...plan,
      goal: 'Old goal',
      todos: [{ id: 't1', content: 'Old step', status: 'completed' }],
    });
    const all = await Promise.all([
      run([editing(1), editing(2)], { left: finished }),
      run([LIST, 'Done.'], { posture: 'ask' }),
      run([LIST, editing(1)], { flags: { planCard: false } }),
    ]);
    for (const { cards } of all)
      expect(cards.join('\n')).not.toMatch(/Goal:|Old step|Move the check/);
  });
});

describe('work without a list', () => {
  it('is reminded once, at the third edited file', async () => {
    const { cards } = await run([1, 2, 3, 4, 5].map(editing));
    const reminded = cards.map((card) => /without a list of steps/.test(card));
    expect(reminded).toEqual([false, false, false, true, false, false]);
  });

  it('is not reminded when it has one', async () => {
    const { cards } = await run([LIST, ...[1, 2, 3, 4].map(editing)]);
    expect(cards.join('\n')).not.toMatch(/without a list of steps/);
  });
});

describe('the end of a run with a list', () => {
  it('goes back once for open steps, naming them, and never blocks', async () => {
    const { notes, calls, result } = await run([
      LIST,
      'All done.',
      'All done.',
    ]);
    expect(notes[2]).toContain('Update the callers (t2)');
    expect(calls).toBe(3);
    expect(result.status).toBe('completed');
  });

  it('accepts steps that are done or dropped with a reason', async () => {
    const { calls, result } = await run([
      LIST,
      [
        [
          'todo',
          {
            done: ['t1', 't2'],
            drop: [{ id: 't3', reason: 'no test script' }],
          },
        ],
      ],
      'Done, without tests.',
    ]);
    expect(calls).toBe(3);
    expect(result.status).toBe('completed');
  });

  it('does not hold a run to a list it did not write', async () => {
    const left = (plan: ThreadPlan): ThreadPlan => ({
      ...plan,
      todos: [{ id: 't1', content: 'Old step', status: 'pending' }],
    });
    expect((await run(['Four.'], { left })).calls).toBe(1);
  });

  it('is not checked when switched off', async () => {
    const { calls } = await run([LIST, 'All done.'], {
      flags: { planClosure: false },
    });
    expect(calls).toBe(2);
  });
});

describe('a reviewer', () => {
  const review: Step = [
    ['delegate', { profile: 'review', objective: 'Review it', scope: 'src/' }],
  ];

  it('gets the plan the run follows', async () => {
    const { delegated } = await run([LIST, review]);
    expect(delegated[0]?.plan?.goal).toBe('One session check');
    expect(delegated[0]?.plan?.todos).toHaveLength(3);
  });

  it('gets none when there is none', async () => {
    const { delegated } = await run([review]);
    expect(delegated).toHaveLength(1);
    expect(delegated[0]?.plan).toBeUndefined();
  });
});
