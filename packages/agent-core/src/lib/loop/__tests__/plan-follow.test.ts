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
/** What an earlier request left in the chat. */
const oldPlan = (plan: ThreadPlan): ThreadPlan => ({
  ...plan,
  goal: 'Old goal',
  todos: [
    { id: 't1', content: 'Old step', status: 'pending', by: 'earlier' },
    { id: 't2', content: 'Other step', status: 'pending', by: 'earlier' },
  ],
  goalBy: 'earlier',
});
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
      texts.filter((text) => /are still open/.test(text)).at(-1) ?? '',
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
      card.includes('Also open, if the request covers it: Update the callers'),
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

  it('says nothing about steps an earlier request left, until the run starts one', async () => {
    const { cards } = await run(
      [
        ...[1, 2, 3, 4, 5, 6].map(editing),
        [['todo', { start: 't1' }]],
        editing(7),
      ],
      { left: oldPlan },
    );
    expect(cards.slice(0, 7).join('\n')).not.toMatch(/Old/);
    expect(cards[7]).toContain('Now: step 1 of 2, Old step (t1)');
    // Only the run can say that the old goal is its own.
    expect(cards[7]).not.toContain('Goal:');
  });

  it('does not bring back the old goal when an old step is closed on the way to new work', async () => {
    const closeAndWrite: Step = [
      [
        'todo',
        {
          done: ['t1'],
          todos: [{ content: 'Fix the typo', status: 'in_progress' }],
        },
      ],
    ];
    const { cards, calls } = await run(
      [
        closeAndWrite,
        ...[1, 2, 3, 4, 5, 6].map(editing),
        [['todo', { done: ['t3'] }]],
        'Fixed.',
      ],
      { left: oldPlan },
    );
    expect(cards[1]).toContain('Now: step 3 of 3, Fix the typo (t3)');
    expect(cards.join('\n')).not.toMatch(/Old goal|Other step/);
    // Its own step is done, so nothing is left to ask about.
    expect(calls).toBe(9);
  });

  const PHASES = [
    { id: 't1', content: 'P1 parser' },
    { id: 't2', content: 'P1 parser tests' },
    { id: 't3', content: 'P2 api' },
  ];
  const phaseOne = { label: 'Phase 1', items: ['t1', 't2'] };
  const done = (id: string, content: string) => ({
    id,
    content,
    status: 'completed',
  });

  it.each<[string, Record<string, unknown>]>([
    ['with progress alone', { done: ['t1', 't2'] }],
    [
      'with the list sent again and phase 2 reworded',
      {
        todos: [
          done('t1', 'P1 parser'),
          done('t2', 'P1 parser tests'),
          { id: 't3', content: 'P2 HTTP api' },
        ],
      },
    ],
    [
      'with the list sent again without ids',
      {
        merge: false,
        todos: [
          { content: 'P1 parser', status: 'completed' },
          { content: 'P1 parser tests', status: 'completed' },
          { content: 'P2 api' },
        ],
      },
    ],
    [
      'and notes a step for phase 2',
      { done: ['t1', 't2'], todos: [{ content: 'P2: quoted newlines' }] },
    ],
  ])('never pushes past "phase 1 only": it ends %s', async (_, last) => {
    const { cards, notes, calls } = await run([
      [
        [
          'todo',
          { merge: false, todos: PHASES, scope: phaseOne, start: 't1' },
        ],
      ],
      ...[1, 2, 3, 4, 5, 6].map(editing),
      [['todo', last]],
      'Phase 1 is done.',
    ]);
    expect(cards[1]).toContain('Now: step 1 of 3, P1 parser (t1)');
    expect(cards[6]).toContain('Open step: P1 parser tests (t2)');
    expect(cards.join('\n')).not.toMatch(/P2/);
    expect(notes.join('')).toBe('');
    expect(calls).toBe(9);
  });

  it('does not say what comes next when the run named no scope', async () => {
    const { cards, notes } = await run([
      [['todo', { merge: false, todos: PHASES, start: 't1' }]],
      [['todo', { done: ['t1', 't2'] }]],
      editing(1),
      'Phase 1 is done.',
    ]);
    expect(cards.slice(2).join('\n')).not.toMatch(/P2/);
    // It may ask once, and does not order.
    expect(notes[4]).toMatch(/P2 api[^]*If the request does not cover them/);
  });

  it('says nothing in Ask, or when switched off', async () => {
    const all = await Promise.all([
      run([LIST, 'Done.'], { posture: 'ask' }),
      run([LIST, editing(1)], { flags: { planFollow: false } }),
    ]);
    for (const { cards } of all)
      expect(cards.join('\n')).not.toMatch(/Goal:|Move the check/);
  });
});

describe('work without a list', () => {
  it('is reminded once, at the third edited file', async () => {
    const { cards } = await run([1, 2, 3, 4, 5].map(editing), {
      flags: { planTrigger: true },
    });
    const reminded = cards.map((card) => /without a list of steps/.test(card));
    expect(reminded).toEqual([false, false, false, true, false, false]);
  });

  it('is not reminded when it has one', async () => {
    const { cards } = await run([LIST, ...[1, 2, 3, 4].map(editing)], {
      flags: { planTrigger: true },
    });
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

  it('takes a question to the user as an answer', async () => {
    const question = 'Postgres or SQLite?';
    const scoped: Step = [
      [
        'todo',
        {
          todos: [{ content: 'Pick a database' }],
          scope: { label: 'All of it', all: true },
        },
      ],
    ];
    const { calls, notes, result } = await run([scoped, question, question]);
    expect(notes[2]).toMatch(/ask your question again and stop/);
    expect(calls).toBe(3);
    expect(result.status).toBe('completed');
    expect(result.limitReason).toBeUndefined();
  });

  it('does not hold a run to steps an earlier request left', async () => {
    expect((await run(['Four.'], { left: oldPlan })).calls).toBe(1);
    const noted: Step = [['plan', { action: 'decide', text: 'Use tabs' }]];
    expect((await run([noted, 'Noted.'], { left: oldPlan })).calls).toBe(2);
  });

  it('asks once whether the request covers the rest of an old plan it went on with', async () => {
    const { notes, calls, result } = await run(
      [
        [['todo', { start: 't1' }]],
        [['todo', { done: ['t1'] }]],
        'All done.',
        'Step 1 is done. Left: the other step.',
      ],
      { left: oldPlan },
    );
    expect(notes[3]).toContain('Other step (t2)');
    expect(notes[3]).not.toContain('Old step');
    // It asks. An order to finish them would push "do step 1 only" into step 2.
    expect(notes[3]).toMatch(/If the request does not cover them, leave them/);
    expect(calls).toBe(4);
    expect(result.status).toBe('completed');
  });

  it.each<[string, Record<string, unknown>]>([
    [
      'ticks a step and adds one in the same call',
      {
        todos: [
          { id: 't1', content: 'Old step', status: 'in_progress' },
          { content: 'Fix lint' },
        ],
      },
    ],
    [
      'rewords the step it starts',
      {
        todos: [
          { id: 't1', content: 'Old step, part one', status: 'in_progress' },
        ],
      },
    ],
  ])('asks about the rest of an old plan also when the run %s', async (_, first) => {
    const { notes, calls } = await run(
      [
        [['todo', first]],
        [['todo', { done: ['t1', 't3'] }]],
        'All done.',
        'Left: the other step.',
      ],
      { left: oldPlan },
    );
    expect(notes[3]).toContain('Other step (t2)');
    expect(calls).toBe(4);
  });

  it('does not ask past the scope it named, also after a step outside it', async () => {
    const { calls } = await run(
      [
        [
          [
            'todo',
            { scope: { label: 'Step 1', items: ['t1'] }, done: ['t1'] },
          ],
        ],
        [['todo', { start: 't2' }]],
        [['todo', { done: ['t2'] }]],
        'Both are done.',
      ],
      {
        left: (plan) => ({
          ...oldPlan(plan),
          todos: [
            ...oldPlan(plan).todos,
            { id: 't3', content: 'Third', status: 'pending', by: 'earlier' },
          ],
        }),
      },
    );
    expect(calls).toBe(4);
  });

  it.each<[string, Record<string, unknown>]>([
    ['it starts the step', { start: 't1' }],
    [
      'it sends the list as a new one',
      {
        merge: false,
        todos: [
          { id: 't1', content: 'Old step', status: 'in_progress' },
          { id: 't2', content: 'Other step', status: 'pending' },
        ],
      },
    ],
  ])('keeps to the scope an earlier request set around the step when %s', async (_, first) => {
    const { calls } = await run(
      [
        [['todo', first]],
        [['todo', { done: ['t1'] }]],
        'Phase 1 is done.',
      ],
      {
        left: (plan) => ({
          ...oldPlan(plan),
          scope: { runId: 'earlier', label: 'Phase 1', todoIds: ['t1'] },
        }),
      },
    );
    expect(calls).toBe(3);
  });

  it('does not ask a run that only closed an old step', async () => {
    const { calls } = await run([[['todo', { done: ['t1'] }]], 'Four.'], {
      left: oldPlan,
    });
    expect(calls).toBe(2);
  });

  it('does not ask when the run said which steps the request covers', async () => {
    const scoped: Step = [
      ['todo', { scope: { label: 'Step 1', items: ['t1'] }, done: ['t1'] }],
    ];
    const { calls } = await run([scoped, 'Step 1 is done.'], { left: oldPlan });
    expect(calls).toBe(2);
  });

  it('is not checked in Ask, or when switched off', async () => {
    const all = await Promise.all([
      run([LIST, 'All done.'], { posture: 'ask' }),
      run([LIST, 'All done.'], { flags: { planFollow: false } }),
    ]);
    expect(all.map(({ calls }) => calls)).toEqual([2, 2]);
  });
});

describe('a reviewer', () => {
  const review: Step = [
    ['delegate', { profile: 'review', objective: 'Review it', scope: 'src/' }],
  ];

  it('gets the steps the run took on', async () => {
    const { delegated } = await run([LIST, review]);
    expect(delegated[0]?.plan?.goal).toBe('One session check');
    expect(delegated[0]?.plan?.todos).toHaveLength(3);
  });

  it('sees a step that is reported in the turn that asks for it', async () => {
    const { delegated } = await run([
      LIST,
      [['todo', { done: ['t1', 't2'] }], ...(review as [string, object][])] as Step,
    ]);
    expect(delegated[0]?.plan?.todos.map((step) => step.status)).toEqual([
      'completed',
      'completed',
      'pending',
    ]);
  });

  it('gets none when the run took on none', async () => {
    const { delegated } = await run([review], { left: oldPlan });
    expect(delegated).toHaveLength(1);
    expect(delegated[0]?.plan).toBeUndefined();
  });
});
