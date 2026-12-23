import { describe, expect, it } from 'vitest';
import {
  emptyThreadPlan,
  formatThreadPlanForPrompt,
  parseThreadPlan,
  isWorkedOn,
  planHasOpenWork,
  planOfRun,
  planScopedTodos,
  selectPlanForRewind,
} from '@agent/agent-models';

import {
  applyPlanAction,
  applyTodoUpdate,
  createInMemoryPlanStore,
  createPlanTools,
} from '../plan';
import { createToolRegistry } from '../registry';

describe('thread plan mutations', () => {
  it('journals goal, notes, decisions, then locks a final plan', () => {
    let plan = emptyThreadPlan('t1');
    const goal = applyPlanAction(plan, {
      action: 'set_goal',
      text: 'Add thread plan artifacts',
    }, 'r1');
    expect(goal.ok).toBe(true);
    if (!goal.ok) return;
    plan = goal.plan;

    const note = applyPlanAction(plan, {
      action: 'note',
      kind: 'approach',
      text: 'Journal in Agent, not Ask-only',
    }, 'r1');
    expect(note.ok).toBe(true);
    if (!note.ok) return;
    plan = note.plan;

    const decide = applyPlanAction(plan, {
      action: 'decide',
      text: 'One plan.json per thread',
    }, 'r1');
    expect(decide.ok).toBe(true);
    if (!decide.ok) return;
    plan = decide.plan;

    const locked = applyPlanAction(plan, {
      action: 'finalize',
      text: 'Persist plan.json. Inject into assembleContext. Todos track work.',
    }, 'r1');
    expect(locked.ok).toBe(true);
    if (!locked.ok) return;
    expect(locked.plan.final).toMatch(/plan\.json/);
    expect(locked.plan.decisions[0]?.text).toMatch(/One plan.json/);
  });

  it('rejects finalize without text', () => {
    const result = applyPlanAction(emptyThreadPlan('t1'), {
      action: 'finalize',
    }, 'r1');
    expect(result.ok).toBe(false);
  });

  it('keeps a single in_progress todo and merges by id', () => {
    const seed = emptyThreadPlan('t1');
    const created = applyTodoUpdate(seed, {
      merge: false,
      todos: [
        { id: 'a', content: 'Types', status: 'completed' },
        { id: 'b', content: 'Tools', status: 'in_progress' },
      ],
    }, 'r1');
    expect(created.ok).toBe(true);
    if (!created.ok) return;

    const merged = applyTodoUpdate(created.plan, {
      merge: true,
      todos: [
        { id: 'b', content: 'Tools', status: 'completed' },
        { id: 'c', content: 'UI', status: 'in_progress' },
        { id: 'd', content: 'Checks', status: 'in_progress' },
      ],
    }, 'r1');
    expect(merged.ok).toBe(true);
    if (!merged.ok) return;
    const inProgress = merged.plan.todos.filter(
      (todo) => todo.status === 'in_progress',
    );
    expect(inProgress).toHaveLength(1);
    expect(inProgress[0]?.id).toBe('d');
    expect(merged.plan.todos.map((todo) => todo.id)).toEqual([
      'a',
      'b',
      'c',
      'd',
    ]);
  });

  it('plan and todo stay available in Ask posture', async () => {
    const store = createInMemoryPlanStore('t1');
    const tools = createToolRegistry(
      createPlanTools(store),
      ['plan', 'todo'],
      'ask',
    );
    expect(tools.byName.has('plan')).toBe(true);
    expect(tools.byName.has('todo')).toBe(true);
    const planTool = tools.byName.get('plan');
    const result = await planTool?.execute(
      { action: 'set_goal', text: 'Ship the journal' },
      {
        runId: 'r1',
        threadId: 't1',
        origin: 'eval',
        signal: new AbortController().signal,
      },
    );
    expect(result).toMatch(/Ship the journal/);
    const saved = await store.read();
    expect(saved.goal).toBe('Ship the journal');
  });

  it('keeps the decisions in the prompt, and drops the journal, once a final plan exists', () => {
    const plan = emptyThreadPlan('t1');
    plan.goal = 'Add plan journal';
    plan.notes = [
      {
        id: 'n1',
        at: '2026-01-01T00:00:00.000Z',
        kind: 'approach',
        text: 'Do not dump forty notes',
      },
    ];
    plan.decisions = [
      {
        id: 'd1',
        at: '2026-01-01T00:00:00.000Z',
        text: 'Thread-scoped artifact',
      },
    ];
    plan.final = 'Write plan.json and inject a slim brief.';
    plan.todos = [
      { id: 'a', content: 'Types', status: 'completed' },
      { id: 'b', content: 'UI card', status: 'in_progress' },
    ];
    const text = formatThreadPlanForPrompt(plan);
    expect(text).toContain('Write plan.json');
    expect(text).toContain('UI card');
    expect(text).not.toContain('Do not dump forty notes');
    expect(text).toContain('Thread-scoped artifact');
  });

  it('treats a locked plan with open todos as unfinished work', () => {
    const plan = emptyThreadPlan('t1');
    expect(planHasOpenWork(plan)).toBe(false);
    plan.final = 'Ship it';
    plan.todos = [{ id: 'a', content: 'Types', status: 'pending' }];
    expect(planHasOpenWork(plan)).toBe(true);
    plan.todos = [{ id: 'a', content: 'Types', status: 'completed' }];
    expect(planHasOpenWork(plan)).toBe(false);
  });

  it('finalize clears open todos so a locked plan stops nudging', () => {
    let plan = emptyThreadPlan('t1');
    plan.todos = [
      { id: 'a', content: 'Types', status: 'in_progress' },
      { id: 'b', content: 'Tests', status: 'pending' },
    ];
    expect(planHasOpenWork(plan)).toBe(false); 

    const result = applyPlanAction(plan, { action: 'finalize', text: 'Ship it' }, 'r1');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    plan = result.plan;

    expect(plan.final).toBe('Ship it');
    expect(plan.todos).toEqual([]);
    expect(planHasOpenWork(plan)).toBe(false);
  });

  it('restores the last plan written at or before the rewind seq', () => {
    const first = emptyThreadPlan('t1');
    first.goal = 'v1';
    first.ledgerSeq = 4;
    const second = emptyThreadPlan('t1');
    second.goal = 'v2';
    second.ledgerSeq = 12;
    expect(selectPlanForRewind([first, second], 10, 't1').goal).toBe('v1');
    expect(selectPlanForRewind([first, second], 12, 't1').goal).toBe('v2');
    expect(selectPlanForRewind([first, second], 2, 't1').goal).toBe('');
  });
});

const inRun = {
  runId: 'r1',
  threadId: 't1',
  origin: 'eval' as const,
  signal: new AbortController().signal,
};

async function listOf(...steps: string[]) {
  const store = createInMemoryPlanStore('t1');
  const todo = createToolRegistry(createPlanTools(store)).byName.get('todo');
  if (!todo) throw new Error('no todo tool');
  const call = (args: Record<string, unknown>, runId = 'r1') =>
    todo.execute(args, { ...inRun, runId });
  await call({ merge: false, todos: steps.map((content) => ({ content })) });
  return {
    call,
    steps: async () =>
      (await store.read()).todos.map((step) => `${step.id} ${step.status}`),
    read: store.read,
  };
}

describe('todo progress', () => {
  it('ticks and starts steps by id alone', async () => {
    const list = await listOf('Types', 'Tools', 'Tests');
    await list.call({ start: 't1' });
    await list.call({ done: ['t1'], start: 't2' });
    expect(await list.steps()).toEqual([
      't1 completed',
      't2 in_progress',
      't3 pending',
    ]);
  });

  it('a step started and finished in one call is finished', async () => {
    const list = await listOf('Types', 'Tools');
    await list.call({ start: 't1', done: ['t1'] });
    expect(await list.steps()).toEqual(['t1 completed', 't2 pending']);
  });

  it('starting another step puts the unfinished one back', async () => {
    const list = await listOf('Types', 'Tools');
    await list.call({ start: 't2' });
    await list.call({ start: 't1' });
    expect(await list.steps()).toEqual(['t1 in_progress', 't2 pending']);
  });

  it('drops a step with its reason, and refuses one without', async () => {
    const list = await listOf('Types', 'Docs');
    expect(await list.call({ drop: [{ id: 't2' }] })).toMatch(/^Rejected/);
    expect(await list.steps()).toEqual(['t1 pending', 't2 pending']);

    const shown = await list.call({
      drop: [{ id: 't2', reason: 'the folder has no docs' }],
    });
    expect(shown).toContain('the folder has no docs');
    expect(await list.steps()).toEqual(['t1 pending', 't2 dropped']);
  });

  it('names an id it does not know, and applies the rest', async () => {
    const list = await listOf('Types');
    expect(await list.call({ done: ['t1', 't9'] })).toContain('"t9"');
    expect(await list.steps()).toEqual(['t1 completed']);
  });

  it('an unknown start leaves the current step alone', async () => {
    const list = await listOf('Types', 'Tools');
    await list.call({ start: 't1' });
    await list.call({ start: 't9' });
    expect(await list.steps()).toEqual(['t1 in_progress', 't2 pending']);
  });

  it('says which text a reused id replaced', async () => {
    const list = await listOf('Types', 'Tools');
    const shown = await list.call({ todos: [{ id: 't2', content: 'Docs' }] });
    expect(shown).toContain('t2 was "Tools"');
  });

  it('keeps every step, whatever ids a call brings', async () => {
    // A small fixed-seed generator: the same thousand calls on every machine.
    let seed = 7;
    const pick = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    const list = await listOf('First');
    for (let i = 0; i < 1000; i++) {
      const before = (await list.read()).todos;
      const merge = pick(3) > 0 && before.length < 18;
      const steps = Array.from({ length: 1 + pick(5) }, (_, n) => ({
        content: `Step ${i}.${n}`,
        ...(pick(2) ? { id: `t${1 + pick(9)}` } : {}),
      }));
      const shown = await list.call({ merge, todos: steps });
      const after = (await list.read()).todos;
      const texts = after.map((step) => step.content);
      expect(texts).toEqual(
        expect.arrayContaining(steps.map((step) => step.content)),
      );
      expect(new Set(after.map((step) => step.id)).size).toBe(after.length);
      if (!merge) continue;
      for (const step of before)
        if (!texts.includes(step.content))
          expect(shown).toContain(`${step.id} was "${step.content}"`);
    }
  });

  it('refuses a list that is too long, or a step without text, and changes nothing', async () => {
    const list = await listOf('First');
    const many = Array.from({ length: 24 }, (_, i) => ({ content: `S${i}` }));
    expect(await list.call({ todos: many })).toMatch(/^Rejected/);
    expect(await list.call({ todos: [{ content: 'A' }, { id: 'x' }] })).toMatch(
      /^Rejected/,
    );
    expect(await list.steps()).toEqual(['t1 pending']);
  });

  it.each(['clear', 'finalize'])(
    'says which open steps "%s" takes off the list',
    async (action) => {
      const store = createInMemoryPlanStore('t1');
      const tools = createToolRegistry(createPlanTools(store)).byName;
      const todos = [
        { content: 'Types', status: 'completed' },
        { content: 'Tools' },
      ];
      await tools.get('todo')?.execute({ merge: false, todos }, inRun);
      const shown = await tools
        .get('plan')
        ?.execute({ action, text: 'Ship it' }, inRun);
      expect(shown).toContain('t2 was "Tools"');
      expect(shown).not.toContain('Types');
    },
  );

  it('new steps end the scope of an earlier request', async () => {
    const list = await listOf('Phase 1', 'Phase 2');
    await list.call({ scope: { label: 'Phase 1', items: ['t1'] } });
    await list.call({ done: ['t1'] });
    const shown = await list.call(
      { todos: [{ content: 'Fix the typo' }] },
      'r2',
    );
    expect(shown).not.toMatch(/Scope of the current request/);
    expect(shown).toMatch(/Fix the typo \(id t3\)/);
  });

  it('says when a started step is outside the scope, and does not widen it', async () => {
    const list = await listOf('Phase 1', 'Phase 2');
    await list.call({ scope: { label: 'Phase 1', items: ['t1'] } });
    const shown = await list.call({ done: ['t1'], start: 't2' });
    expect(shown).toContain('t2 is outside the scope "Phase 1"');
    expect(shown).toMatch(/Phase 2 \(id t2\)/);
    expect(await list.call({ start: 't1' })).not.toMatch(/outside the scope/);
  });

  it('sending the list again changes no status that the call leaves out', async () => {
    const list = await listOf('Types', 'Tools', 'UI');
    await list.call({ done: ['t1'], start: 't2' });
    await list.call({ drop: [{ id: 't3', reason: 'cancelled' }] });
    const again = ['Types', 'Tools', 'UI'].map((content, i) => ({
      id: `t${i + 1}`,
      content,
    }));
    for (const merge of [true, false]) {
      await list.call({ merge, todos: again });
      expect(await list.steps()).toEqual([
        't1 completed',
        't2 in_progress',
        't3 dropped',
      ]);
    }
    // The call has no way to say "dropped", so "pending" does not reopen it.
    await list.call({ todos: [{ ...again[2], status: 'pending' }] });
    expect((await list.steps())[2]).toBe('t3 dropped');
    await list.call({ start: 't3' });
    expect((await list.steps())[2]).toBe('t3 in_progress');
  });

  it('finds a step sent without an id by its text', async () => {
    const list = await listOf('Types', 'Tools');
    await list.call({ todos: [{ content: 'Types', status: 'completed' }] });
    expect(await list.steps()).toEqual(['t1 completed', 't2 pending']);
  });

  it('does not mark a new step done because the old one with its id is', async () => {
    const list = await listOf('Parser', 'Tests');
    const shown = await list.call({
      done: ['t1'],
      todos: [{ id: 't1', content: 'CSV button' }],
    });
    expect(await list.steps()).toEqual(['t1 pending', 't2 pending']);
    expect(shown).toContain('t1 was "Parser"');
    expect(shown).toMatch(/gave t1 another text/);
  });

  it('says a step is gone also when another one has the same text', async () => {
    const list = await listOf('npm test passes', 'UI', 'npm test passes');
    const shown = await list.call({ todos: [{ id: 't3', content: 'Docs' }] });
    expect(shown).toContain('t3 was "npm test passes"');
  });

  describe('a list of a later request', () => {
    const OTHER = [
      { id: 't1', content: 'Add CSV button' },
      { id: 't2', content: 'Wire export' },
      { id: 't3', content: 'npm test passes' },
    ];
    const finished = async () => {
      const list = await listOf('Parser', 'Docs', 'npm test passes');
      await list.call({
        done: ['t1', 't3'],
        drop: [{ id: 't2', reason: 'no docs folder' }],
      });
      return list;
    };
    const open = ['t1 pending', 't2 pending', 't3 pending'];

    it('starts open, whatever the old steps with its ids and texts were', async () => {
      const list = await finished();
      await list.call({ merge: false, todos: OTHER }, 'r2');
      expect(await list.steps()).toEqual(open);
      const again = await finished();
      const pending = OTHER.map((step) => ({ ...step, status: 'pending' }));
      await again.call({ merge: false, todos: pending }, 'r2');
      expect(await again.steps()).toEqual(open);
    });

    it('starts open also when it is sent without ids', async () => {
      const todos = OTHER.map(({ content }) => ({ content }));
      const replaced = await finished();
      await replaced.call({ merge: false, todos }, 'r2');
      const statuses = (await replaced.steps()).map((step) => step.slice(3));
      expect(statuses).toEqual(['pending', 'pending', 'pending']);

      const added = await finished();
      await added.call({ todos }, 'r2');
      const { todos: all } = await added.read();
      expect(all).toHaveLength(6);
      expect(all.slice(3).map((step) => [step.by, step.status])).toEqual([
        ['r2', 'pending'],
        ['r2', 'pending'],
        ['r2', 'pending'],
      ]);
    });
  });

  it('ticks a known step without its text, and refuses a new one without', async () => {
    const list = await listOf('Types', 'Tools');
    await list.call({ todos: [{ id: 't1', status: 'completed' }] });
    expect(await list.steps()).toEqual(['t1 completed', 't2 pending']);
    expect((await list.read()).todos[0].content).toBe('Types');
    expect(await list.call({ todos: [{ id: 't9' }] })).toMatch(/^Rejected/);
  });

  it('a later request that sends the whole plan anew reopens nothing', async () => {
    const list = await listOf('Parser', 'Tests', 'API', 'UI');
    await list.call({ done: ['t1'], drop: [{ id: 't2', reason: 'no tests' }] });
    const todos = [
      { id: 't1', content: 'Parser' },
      { id: 't2', content: 'Tests', status: 'pending' },
      { id: 't3', content: 'API', status: 'in_progress' },
      { id: 't4', content: 'UI', status: 'pending' },
    ];
    await list.call({ merge: false, todos }, 'r2');
    expect(await list.steps()).toEqual([
      't1 completed',
      't2 dropped',
      't3 in_progress',
      't4 pending',
    ]);
  });

  it('steps written over finished ones are the new request\'s own', async () => {
    const list = await listOf('Parser', 'Docs');
    await list.call({ done: ['t1', 't2'] });
    const shown = await list.call(
      { todos: [{ id: 't1', content: 'CSV button', status: 'pending' }] },
      'r2',
    );
    expect(shown).not.toMatch(/earlier request/);
    expect(planOfRun(await list.read(), 'r2')?.todos).toHaveLength(1);
  });

  it('one shared check does not make a new list the old one', async () => {
    const list = await listOf('Parser', 'npm test passes');
    await list.call({ done: ['t1'] });
    const todos = [
      { id: 't1', content: 'Fix the colour' },
      { id: 't2', content: 'npm test passes' },
    ];
    const shown = await list.call({ merge: false, todos }, 'r2');
    expect(shown).not.toMatch(/earlier request/);
    expect(planOfRun(await list.read(), 'r2')?.todos).toHaveLength(2);
  });

  it('naming a scope takes over the step an earlier run was at', async () => {
    for (const scope of [
      { label: 'All', all: true },
      { label: 'Tools', items: ['t2'] },
    ]) {
      const list = await listOf('Types', 'Tools');
      await list.call({ done: ['t1'], start: 't2' });
      await list.call({ scope }, 'r2');
      const [, step] = (await list.read()).todos;
      expect(isWorkedOn(step, 'r2')).toBe(true);
    }
  });

  it('says that a scope ended when the plan is made final', async () => {
    const store = createInMemoryPlanStore('t1');
    const tools = createToolRegistry(createPlanTools(store)).byName;
    const scope = { label: 'Phase 1', items: ['P1'] };
    const todos = [{ content: 'P1' }, { content: 'P2' }];
    await tools.get('todo')?.execute({ merge: false, todos, scope }, inRun);
    expect(
      await tools
        .get('plan')
        ?.execute({ action: 'finalize', text: 'Both phases' }, inRun),
    ).toMatch(/scope "Phase 1" ended[^]*name the scope again/);
  });

  describe('a scope, when the run writes its list anew', () => {
    const scoped = async () => {
      const list = await listOf('P1 parser', 'P1 tests', 'P2 api');
      await list.call({ scope: { label: 'Phase 1', items: ['t1', 't2'] } });
      return list;
    };
    const covered = async (list: Awaited<ReturnType<typeof listOf>>) =>
      planScopedTodos(await list.read())?.map((step) => step.content);

    it('follows its steps to their new ids', async () => {
      const list = await scoped();
      const todos = ['P1 parser', 'P1 quoting', 'P1 tests', 'P2 api'];
      await list.call({
        merge: false,
        todos: todos.map((content, i) => ({ id: `t${i + 1}`, content })),
      });
      expect(await covered(list)).toEqual(['P1 parser', 'P1 tests']);
    });

    it('stays on a step whose old id went to a new one', async () => {
      const list = await scoped();
      const shown = await list.call({
        merge: false,
        todos: [
          { id: 't1', content: 'P1 tests', status: 'in_progress' },
          { id: 't2', content: 'P1 quoting' },
          { id: 't3', content: 'P2 api' },
        ],
      });
      expect(await covered(list)).toEqual(['P1 tests']);
      expect(shown).not.toMatch(/outside the scope/);
    });

    it('never passes to the step that got the id of a scoped one', async () => {
      const list = await scoped();
      const shown = await list.call({
        merge: false,
        todos: [
          { id: 't1', content: 'P1 parser and tests', status: 'completed' },
          { id: 't2', content: 'P2 api' },
        ],
      });
      // It covers nothing until the run names it again, and not the whole list.
      expect(await covered(list)).toEqual([]);
      expect(shown).toMatch(/"Phase 1" no longer has "P1 parser", "P1 tests"/);
      expect(parseThreadPlan(await list.read(), 't1').scope?.label).toBe(
        'Phase 1',
      );
    });
  });

  it('"the whole plan" covers steps that are added later', async () => {
    const list = await listOf('Parser', 'API');
    await list.call({ scope: { label: 'Go', all: true }, start: 't1' }, 'r2');
    const shown = await list.call(
      { done: ['t1'], todos: [{ content: 'API: auth' }], start: 't3' },
      'r2',
    );
    expect(shown).toContain('covers the whole plan');
    expect(shown).not.toMatch(/outside|Work only on/);
    expect(planOfRun(await list.read(), 'r2')?.todos).toHaveLength(3);
  });

  it('refuses a scope that names no step, and changes nothing', async () => {
    const list = await listOf('Phase 1');
    const shown = await list.call({
      done: ['t1'],
      scope: { label: 'Phase 1' },
    });
    expect(shown).toMatch(/^Rejected: scope needs items/);
    expect(await list.steps()).toEqual(['t1 pending']);
  });

  it('starts the step a call names, wherever it stands in the list', async () => {
    const list = await listOf('Types', 'Tools');
    await list.call({ start: 't2' });
    await list.call({
      todos: [{ id: 't1', content: 'Types', status: 'in_progress' }],
    });
    expect(await list.steps()).toEqual(['t1 in_progress', 't2 pending']);
  });

  it('the scope the user set stays when its run adds a step after finishing it', async () => {
    const list = await listOf('Phase 1', 'Phase 2');
    await list.call({ scope: { label: 'Phase 1', items: ['t1'] } });
    await list.call({ done: ['t1'] });
    const shown = await list.call({ todos: [{ content: 'Fix lint' }] });
    expect(shown).toContain('Scope of the current request: Phase 1');
  });

  it('an old scope does not survive because a new list has the same check', async () => {
    const list = await listOf('Phase 1', 'npm test passes');
    await list.call({ scope: { label: 'Phase 1', items: ['t1', 't2'] } });
    const own = [
      { id: 't1', content: 'Fix the link' },
      { id: 't2', content: 'npm test passes' },
    ];
    const shown = await list.call({ merge: false, todos: own }, 'r2');
    expect(shown).not.toMatch(/Scope of|in scope/);
  });

  it('new steps leave the scope alone while its steps are worked on', async () => {
    const list = await listOf('Phase 1', 'Phase 2');
    await list.call({ scope: { label: 'Phase 1', items: ['t1'] } });
    await list.call({ start: 't1' }, 'r2');
    await list.call({ todos: [{ content: 'Part of phase 1' }] }, 'r2');
    expect((await list.read()).scope?.label).toBe('Phase 1');
  });

  // Sent by glm-5.3 in a real chat: the list was wiped and the reply looked fine.
  it.each([
    { items: '[{"content":"Phase 1"}]', label: 'Phases', merge: false },
    { done: ['t1'], items: ['t2'], label: 'Phase 2' },
    { merge: false },
    { merge: false, todos: '[{"content":"Phase 1"}]' },
  ])('refuses a call it does not understand, and keeps the list: %j', async (args) => {
    const list = await listOf('Types', 'Tools');
    const shown = await list.call(args);
    expect(shown).toMatch(/^Rejected.*Write steps as todos.*as scope:/);
    expect(await list.steps()).toEqual(['t1 pending', 't2 pending']);
  });

  it('empties the list only when the call says so', async () => {
    const list = await listOf('Types');
    expect(await list.call({ merge: false, todos: [] })).toContain(
      't1 was "Types"',
    );
    expect(await list.steps()).toEqual([]);
  });

  it('refuses a call that asks for nothing', async () => {
    const list = await listOf('Types');
    expect(await list.call({})).toMatch(/^Rejected/);
  });

  it('survives storage with its reason; a dropped step without one is open again', () => {
    const steps = [
      { id: 't1', content: 'Docs', status: 'dropped', reason: 'no docs' },
      { id: 't2', content: 'Tests', status: 'dropped' },
    ];
    expect(parseThreadPlan({ todos: steps }, 't1').todos).toEqual([
      steps[0],
      { id: 't2', content: 'Tests', status: 'pending' },
    ]);
  });
});

describe('what a run took on', () => {
  const context = {
    runId: 'old',
    threadId: 't1',
    origin: 'eval' as const,
    signal: new AbortController().signal,
  };
  const context2 = () => ({ ...context, runId: 'new' });
  const OLD = [
    { id: 't1', content: 'Drop the table' },
    { id: 't2', content: 'Update the docs' },
  ];

  /** A goal and two steps from run `old`; then the calls of run `new`. */
  async function after(...calls: Array<['plan' | 'todo', object]>) {
    const store = createInMemoryPlanStore('t1');
    const tools = createToolRegistry(createPlanTools(store)).byName;
    const send = (name: string, args: object, runId: string) =>
      tools.get(name)?.execute({ ...args }, { ...context, runId });
    await send('plan', { action: 'set_goal', text: 'Move to OAuth' }, 'old');
    await send('todo', { merge: false, todos: OLD }, 'old');
    for (const [name, args] of calls) await send(name, args, 'new');
    const taken = planOfRun(await store.read(), 'new');
    return taken && [taken.goal, ...taken.todos.map((step) => step.content)];
  }

  it('is nothing until it writes or starts a step, or sets the goal', async () => {
    expect(await after()).toBeNull();
    expect(await after(['todo', { done: ['t1'] }])).toBeNull();
    expect(
      await after(['plan', { action: 'decide', text: 'Use tabs' }]),
    ).toBeNull();
    expect(
      await after(['todo', { drop: [{ id: 't2', reason: 'no docs' }] }]),
    ).toBeNull();
  });

  it('is only the old step it starts', async () => {
    expect(await after(['todo', { start: 't2' }])).toEqual([
      '',
      'Update the docs',
    ]);
  });

  it('is its own steps, without the old goal, also when it numbers them t1, t2', async () => {
    const own = [{ id: 't1', content: 'Fix the typo' }];
    expect(await after(['todo', { merge: false, todos: own }])).toEqual([
      '',
      'Fix the typo',
    ]);
    expect(
      await after(['todo', { todos: [{ content: 'Fix the typo' }] }]),
    ).toEqual(['', 'Fix the typo']);
  });

  it('is its own steps, without the old goal, also when one is worded the same', async () => {
    const own = [{ id: 't1', content: 'Fix the typo' }, OLD[1]];
    expect(await after(['todo', { merge: false, todos: own }])).toEqual([
      '',
      'Fix the typo',
      'Update the docs',
    ]);
  });

  it('loses the old goal when it leaves the old steps for its own', async () => {
    const own = [{ id: 't1', content: 'Fix the typo' }];
    expect(
      await after(
        ['todo', { start: 't1' }],
        ['todo', { merge: false, todos: own }],
      ),
    ).toEqual(['', 'Fix the typo']);
    expect(
      await after(
        ['todo', { merge: false, todos: [...own, { id: 't2', content: 'B' }] }],
        ['todo', { scope: { label: 'Typo', items: ['t1'] } }],
        ['todo', { start: 't2' }],
      ),
    ).toEqual(['', 'Fix the typo', 'B']);
  });

  it('is nothing when its scope matches no step, also when an old scope stands', async () => {
    const list = await listOf('Phase 1', 'Phase 2');
    await list.call({ scope: { label: 'Phase 1', items: ['t1'] } });
    await list.call({ scope: { label: 'X', items: ['nope'] } }, 'r2');
    expect(planOfRun(await list.read(), 'r2')).toBeNull();
  });

  it('does not get the old goal back by closing an old step', async () => {
    expect(
      await after([
        'todo',
        { done: ['t1'], todos: [{ content: 'Fix the typo' }] },
      ]),
    ).toEqual(['', 'Fix the typo']);
    expect(
      await after(
        ['todo', { start: 't1' }],
        ['todo', { done: ['t1'], todos: [{ content: 'Fix the typo' }] }],
      ),
    ).toEqual(['', 'Drop the table', 'Fix the typo']);
  });

  it('keeps the goal and the scope it named, unchanged, when it adds a small step', async () => {
    expect(
      await after(
        ['todo', { scope: { label: 'Table', items: ['t1'] }, start: 't1' }],
        ['todo', { done: ['t1'], todos: [{ content: 'Fix lint' }] }],
      ),
    ).toEqual(['Move to OAuth', 'Drop the table']);
  });

  it('has the old goal only when it says so', async () => {
    const final = ['plan', { action: 'finalize', text: 'A plan' }] as const;
    const list = [
      'todo',
      { merge: false, todos: [{ content: 'Drop it' }] },
    ] as const;
    expect(await after([...final], [...list])).toEqual(['', 'Drop it']);
    expect(
      await after(
        [...final],
        [...list],
        ['plan', { action: 'set_goal', text: 'Move to OAuth' }],
      ),
    ).toEqual(['Move to OAuth', 'Drop it']);
  });

  it('is not told to build the final plan of an earlier request', async () => {
    const store = createInMemoryPlanStore('t1');
    const plan = createToolRegistry(createPlanTools(store)).byName.get('plan');
    const old = { ...context, runId: 'old' };
    const text = 'Drop the users table';
    expect(await plan?.execute({ action: 'finalize', text }, old)).toMatch(
      /Final plan is what to build/,
    );
    for (const args of [
      { action: 'decide', text: 'Use tabs' },
      { action: 'set_goal', text: 'Fix the README typo' },
    ]) {
      const shown = await plan?.execute(args, context2());
      expect(shown).not.toMatch(/is what to build/);
      expect(shown).toMatch(/Final plan of an earlier request/);
    }
  });

  it('is told how to take over the goal of the request that made the plan', async () => {
    const store = createInMemoryPlanStore('t1');
    const tools = createToolRegistry(createPlanTools(store)).byName;
    const goal = { action: 'set_goal', text: 'Move to OAuth' };
    await tools.get('plan')?.execute(goal, { ...context, runId: 'old' });
    const write = { merge: false, todos: OLD };
    const shown = await tools.get('todo')?.execute(write, context2());
    expect(shown).toMatch(/Goal of an earlier request[^]*set it again/);
    expect(await tools.get('plan')?.execute(goal, context2())).not.toMatch(
      /earlier request/,
    );
  });

  it('is told which goal and steps are not its own', async () => {
    const list = await listOf('Old step');
    const shown = await list.call(
      { todos: [{ content: 'Fix the typo' }] },
      'r2',
    );
    expect(shown).toContain('Old step (id t1, earlier request)');
    const phase = { label: 'Phase 1', items: ['t1'] };
    const scoped = await listOf('Old step');
    await scoped.call({ scope: phase });
    expect(
      await scoped.call({ todos: [{ content: 'Fix the typo' }] }, 'r2'),
    ).toContain('Old step (id t1, earlier request, in its scope)');
    expect(shown).toMatch(/Fix the typo \(id t2\)/);
  });

  it('tells a run that took on nothing whose steps it sees', async () => {
    const list = await listOf('Phase 1', 'Phase 2');
    const seen = await list.call({ drop: [{ id: 't2', reason: 'no' }] }, 'r2');
    expect(seen).toMatch(/Made for an earlier request/);
    expect(await list.call({ start: 't1' }, 'r2')).not.toMatch(
      /Made for an earlier request/,
    );
  });

  it('is only the step in progress when it sends the old list again', async () => {
    expect(await after(['todo', { todos: OLD }])).toBeNull();
    const started = [{ ...OLD[0], status: 'in_progress' }, OLD[1]];
    expect(await after(['todo', { todos: started }])).toEqual([
      '',
      'Drop the table',
    ]);
  });

  it('is what it says the request covers', async () => {
    expect(
      await after(['todo', { scope: { label: 'All of it', all: true } }]),
    ).toHaveLength(3);
    expect(
      await after(
        ['todo', { done: ['t1'] }],
        ['todo', { scope: { label: 'Docs', items: ['t2'] } }],
      ),
    ).toEqual(['Move to OAuth', 'Update the docs']);
  });

  it('works for a plan from before steps named their run', async () => {
    const store = createInMemoryPlanStore('t1');
    await store.write(parseThreadPlan({ goal: 'Old', todos: OLD }, 't1'));
    const todo = createToolRegistry(createPlanTools(store)).byName.get('todo');
    expect(planOfRun(await store.read(), 'new')).toBeNull();
    await todo?.execute({ start: 't2' }, { ...context, runId: 'new' });
    const taken = planOfRun(await store.read(), 'new');
    expect(taken?.todos.map((step) => step.id)).toEqual(['t2']);
    const all = { scope: { label: 'All', all: true } };
    await todo?.execute(all, { ...context, runId: 'new' });
    expect(planOfRun(await store.read(), 'new')?.goal).toBe('Old');
  });

  it('survives storage', () => {
    const scope = { runId: 'new', label: 'One', todoIds: ['t1'] };
    const todos = [
      { ...OLD[0], by: 'old', startedBy: 'new', status: 'pending' },
    ];
    const stored = { goal: 'Old', goalBy: 'old', todos, scope };
    expect(parseThreadPlan(stored, 't1')).toMatchObject(stored);
  });

  it('tells a new run where open steps come from', () => {
    const plan = parseThreadPlan({ todos: OLD }, 't1');
    const opening = formatThreadPlanForPrompt(plan);
    expect(opening).toMatch(/record what it covers with todo scope/);
    expect(opening).toMatch(/Made for an earlier request/);
  });

  it('does not tell a new run that an old scope or a final plan is its work', () => {
    const scope = { label: 'Phase 1', todoIds: ['t1'] };
    const opening = formatThreadPlanForPrompt(
      parseThreadPlan({ final: 'Build it', todos: OLD, scope }, 't1'),
    );
    expect(opening).toContain('An earlier request covered only: Phase 1');
    expect(opening).not.toMatch(/Final plan is what to build|Work only on/);
  });
});
