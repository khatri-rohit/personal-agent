import {
  isThreadPlanEmpty,
  planScopedTodos,
  planTodoCounts,
  type PlanTodo,
  type ThreadPlan,
} from '@agent/agent-models';

/** Steps a long plan shows before the reader opens the rest. */
const MAX_VISIBLE_STEPS = 8;
/** Finished steps kept in view above the current one in a long plan. */
const STEPS_BEFORE_CURRENT = 2;

export type TurnPlan = {
  plan: ThreadPlan;
  /** The plan was written after this turn's message, not carried over from an earlier one. */
  touched: boolean;
};

const isOpen = (todo: PlanTodo) => todo.status !== 'completed';

/**
 * The plan to show under the thread's last user message, or null. A plan
 * carried over from an earlier turn shows only while it has open steps: runs
 * usually go on with those, and rarely return to a finished plan.
 */
export function planForTurn(
  plan: ThreadPlan | null,
  userSeq: number | undefined,
): TurnPlan | null {
  if (!plan || isThreadPlanEmpty(plan)) return null;
  const touched = userSeq !== undefined && (plan.ledgerSeq ?? 0) > userSeq;
  return touched || plan.todos.some(isOpen) ? { plan, touched } : null;
}

/** Steps the current request covers are still open. */
export function hasOpenSteps(plan: ThreadPlan): boolean {
  return (planScopedTodos(plan) ?? plan.todos).some(isOpen);
}

export function planProgress(plan: ThreadPlan): string {
  const total = plan.todos.length;
  if (total === 0) return plan.final?.trim() ? 'Ready' : 'Draft';
  const done = planTodoCounts(plan).completed;
  return done === total ? `All ${total} done` : `${done} of ${total} done`;
}

/** What a screen reader hears when the agent moves to another step. */
export function currentStepAnnouncement(plan: ThreadPlan): string {
  const index = plan.todos.findIndex((todo) => todo.status === 'in_progress');
  return index < 0
    ? ''
    : `Step ${index + 1} of ${plan.todos.length}: ${plan.todos[index].content}`;
}

/** A long plan cut to the steps around the current one. */
export function foldSteps(todos: PlanTodo[]): {
  earlier: PlanTodo[];
  shown: PlanTodo[];
  later: PlanTodo[];
} {
  if (todos.length <= MAX_VISIBLE_STEPS)
    return { earlier: [], shown: todos, later: [] };
  const inProgress = todos.findIndex((todo) => todo.status === 'in_progress');
  const current = inProgress >= 0 ? inProgress : todos.findIndex(isOpen);
  const last = todos.length - MAX_VISIBLE_STEPS;
  const start =
    current < 0
      ? last
      : Math.min(Math.max(current - STEPS_BEFORE_CURRENT, 0), last);
  const end = start + MAX_VISIBLE_STEPS;
  return {
    earlier: todos.slice(0, start),
    shown: todos.slice(start, end),
    later: todos.slice(end),
  };
}

export function foldedLabel(
  todos: PlanTodo[],
  where: 'earlier' | 'later',
): string {
  const done = todos.filter((todo) => !isOpen(todo)).length;
  const steps = `${todos.length} ${where} step${todos.length === 1 ? '' : 's'}`;
  return done > 0 ? `${steps} · ${done} done` : steps;
}
