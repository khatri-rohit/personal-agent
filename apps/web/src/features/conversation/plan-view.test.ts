import { describe, expect, it } from 'vitest';
import {
  emptyThreadPlan,
  planOpenTodos,
  type PlanTodo,
  type ThreadPlan,
} from '@agent/agent-models';
import {
  currentStepAnnouncement,
  foldedLabel,
  foldSteps,
  planForTurn,
  planProgress,
} from './plan-view';

/** `x` done, `>` current, `.` to do, `-` dropped. */
function todos(marks: string): PlanTodo[] {
  return [...marks].map((mark, i): PlanTodo => {
    const step = { id: `t${i + 1}`, content: `Step ${i + 1}` };
    if (mark === '-') return { ...step, status: 'dropped', reason: 'no need' };
    if (mark === '>') return { ...step, status: 'in_progress' };
    return { ...step, status: mark === 'x' ? 'completed' : 'pending' };
  });
}

function plan(marks: string, extra: Partial<ThreadPlan> = {}): ThreadPlan {
  return { ...emptyThreadPlan('t'), todos: todos(marks), ...extra };
}

const ids = (items: PlanTodo[]) => items.map((todo) => todo.id).join(' ');

describe('which plan a turn shows', () => {
  it('shows nothing without a plan', () => {
    expect(planForTurn(null, 1)).toBeNull();
    expect(planForTurn(emptyThreadPlan('t'), 1)).toBeNull();
  });

  it('shows a plan written in this turn, finished or not', () => {
    expect(planForTurn(plan('xx', { ledgerSeq: 9 }), 5)?.touched).toBe(true);
    expect(planForTurn(plan('x.', { ledgerSeq: 9 }), 5)?.touched).toBe(true);
  });

  it('carries over a plan with open steps, but not a finished one', () => {
    expect(planForTurn(plan('x>.', { ledgerSeq: 3 }), 5)?.touched).toBe(false);
    expect(planForTurn(plan('xxx', { ledgerSeq: 3 }), 5)).toBeNull();
    expect(
      planForTurn(plan('', { goal: 'Old goal', ledgerSeq: 3 }), 5),
    ).toBeNull();
    expect(planForTurn(plan('xx-', { ledgerSeq: 3 }), 5)).toBeNull();
  });
});

describe('open steps', () => {
  it('counts only the steps the current request covers', () => {
    const scope = { label: 'Phase 1', todoIds: ['t1'] };
    expect(ids(planOpenTodos(plan('x.-')))).toBe('t2');
    expect(ids(planOpenTodos(plan('x.', { scope })))).toBe('');
    expect(ids(planOpenTodos(plan('>.', { scope })))).toBe('t1');
  });
});

describe('progress text', () => {
  it('counts finished steps', () => {
    expect(planProgress(plan('xx>.'))).toBe('2 of 4 done');
    expect(planProgress(plan('xxx'))).toBe('All 3 done');
    expect(planProgress(plan('xx-'))).toBe('All 2 done · 1 dropped');
    expect(planProgress(plan('x-.'))).toBe('1 of 2 done · 1 dropped');
    expect(planProgress(plan('-'))).toBe('All dropped');
  });

  it('names the stage of a plan that has no steps', () => {
    expect(planProgress(plan('', { goal: 'Goal' }))).toBe('Draft');
    expect(planProgress(plan('', { final: 'The plan' }))).toBe('Ready');
  });

  it('announces the current step, and nothing when there is none', () => {
    expect(currentStepAnnouncement(plan('x>.'))).toBe('Step 2 of 3: Step 2');
    expect(currentStepAnnouncement(plan('xx.'))).toBe('');
  });
});

describe('a long plan', () => {
  it('shows every step up to eight', () => {
    expect(foldSteps(todos('xxxx>...'))).toMatchObject({
      earlier: [],
      later: [],
    });
  });

  it('keeps the current step in view, with two steps before it', () => {
    const { earlier, shown, later } = foldSteps(todos('xxxxx>......'));
    expect(ids(earlier)).toBe('t1 t2 t3');
    expect(ids(shown)).toBe('t4 t5 t6 t7 t8 t9 t10 t11');
    expect(ids(later)).toBe('t12');
  });

  it('follows the first open step when none is in progress', () => {
    expect(ids(foldSteps(todos('xxxx........')).shown)).toBe(
      't3 t4 t5 t6 t7 t8 t9 t10',
    );
  });

  it('always shows eight, at the start, at the end and when finished', () => {
    expect(ids(foldSteps(todos('>.........')).shown)).toMatch(/^t1 .* t8$/);
    expect(ids(foldSteps(todos('xxxxxxxxx>')).shown)).toMatch(/^t3 .* t10$/);
    expect(ids(foldSteps(todos('xxxxxxxxxx')).shown)).toMatch(/^t3 .* t10$/);
  });

  it('says how many steps are folded and how many of them are done', () => {
    expect(foldedLabel(todos('xxx'), 'earlier')).toBe(
      '3 earlier steps · 3 done',
    );
    expect(foldedLabel(todos('.'), 'later')).toBe('1 later step');
  });
});
