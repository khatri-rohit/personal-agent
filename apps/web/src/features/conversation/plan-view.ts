import {
  isOpenTodo,
  isThreadPlanEmpty,
  isWorkedOn,
  planOfRun,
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
  /** The words above the list. The goal of an earlier request says so. */
  title: string;
  /** This turn worked on the plan; otherwise an earlier turn left it. */
  touched: boolean;
  /** The step that a run of this turn is at. */
  currentId: string | undefined;
};

/**
 * The plan to show under the thread's last user message, or null. A plan
 * this turn did not write shows only while it has open steps: runs usually go
 * on with those, and rarely return to a finished plan.
 */
export function planForTurn(
  plan: ThreadPlan | null,
  turn: { userSeq: number | undefined; runIds: readonly string[] },
): TurnPlan | null {
  if (!plan || isThreadPlanEmpty(plan)) return null;
  const { scope, ...rest } = plan;
  const { userSeq, runIds } = turn;
  const written = userSeq !== undefined && (plan.ledgerSeq ?? 0) > userSeq;
  if (!written && !plan.todos.some(isOpenTodo)) return null;

  const runId = runIds.find((id) => planOfRun(plan, id));
  // Plans from before 0.2.0 do not say whose work they are.
  const unsigned =
    !scope?.runId &&
    !plan.goalBy &&
    plan.todos.every((todo) => !todo.by && !todo.startedBy);
  // Finishing a step of an earlier plan, or noting something, is not working on it.
  const touched =
    written && (runId !== undefined || unsigned || plan.todos.length === 0);
  const ownGoal = unsigned || Boolean(runId && planOfRun(plan, runId)?.goal);
  const goal = plan.goal.trim();
  const title = !touched
    ? ['Earlier plan', goal].filter(Boolean).join(': ')
    : !goal
      ? 'Plan'
      : ownGoal
        ? goal
        : `Plan. Earlier goal: ${goal}`;
  const ownScope = touched && scope?.runId === runId;
  return {
    plan: { ...rest, ...(ownScope && scope ? { scope } : {}) },
    title,
    touched,
    currentId: plan.todos.find((todo) =>
      runIds.some((id) => isWorkedOn(todo, id)),
    )?.id,
  };
}

export function planProgress(plan: ThreadPlan): string {
  if (plan.todos.length === 0) return plan.final?.trim() ? 'Ready' : 'Draft';
  const { completed, dropped } = planTodoCounts(plan);
  const total = plan.todos.length - dropped;
  if (total === 0) return 'All dropped';
  const done =
    completed === total ? `All ${total} done` : `${completed} of ${total} done`;
  return dropped > 0 ? `${done} · ${dropped} dropped` : done;
}

/** What a screen reader hears when the agent moves to another step. */
export function currentStepAnnouncement(
  plan: ThreadPlan,
  currentId: string | undefined,
): string {
  const index = plan.todos.findIndex((todo) => todo.id === currentId);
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
  const current = inProgress >= 0 ? inProgress : todos.findIndex(isOpenTodo);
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
  const done = todos.filter((todo) => todo.status === 'completed').length;
  const steps = `${todos.length} ${where} step${todos.length === 1 ? '' : 's'}`;
  return done > 0 ? `${steps} · ${done} done` : steps;
}
