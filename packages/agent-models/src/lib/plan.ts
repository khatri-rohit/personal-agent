/**
 * Thread plan journal and todos: the model updates it, then the run sticks to it.
 */

export const MAX_PLAN_NOTES = 40;
export const MAX_PLAN_DECISIONS = 20;
export const MAX_PLAN_TODOS = 24;
export const MAX_PLAN_GOAL_CHARS = 400;
export const MAX_PLAN_NOTE_CHARS = 800;
export const MAX_PLAN_FINAL_CHARS = 8_000;
export const MAX_PLAN_TODO_CHARS = 240;
export const MAX_PLAN_SCOPE_LABEL_CHARS = 80;
export const MAX_PLAN_PROMPT_NOTES = 8;

export type PlanNoteKind = 'note' | 'approach' | 'constraint';
export type PlanAction =
  | 'set_goal'
  | 'note'
  | 'decide'
  | 'finalize'
  | 'revise'
  | 'clear';

export type PlanNote = {
  id: string;
  at: string;
  kind: PlanNoteKind;
  text: string;
};

export type PlanDecision = {
  id: string;
  at: string;
  text: string;
};

/** One step of the plan. A step that will not be done says why. */
export type PlanTodo = {
  id: string;
  content: string;
  /** The run that wrote it. A tick or another wording does not change it. Absent on steps from before 0.2.0. */
  by?: string;
  /** The last run that started it. */
  startedBy?: string;
} & (
  | { status: 'pending' | 'in_progress' | 'completed' }
  | { status: 'dropped'; reason: string }
);
export type PlanTodoStatus = PlanTodo['status'];

/**
 * What a request covers, as its run named it. It holds for that run only, and
 * nothing but naming changes it: "phase 1" must not grow into phase 2 because
 * a step was added.
 */
export type PlanScope = {
  /** Absent on scopes from before 0.2.0. */
  runId?: string;
  /** The user's words for it. */
  label: string;
  /** The whole plan, also the steps that are added later. */
  all?: true;
  todoIds: string[];
};

export type ThreadPlan = {
  threadId: string;
  goal: string;
  /** The run that set the goal. */
  goalBy?: string;
  notes: PlanNote[];
  decisions: PlanDecision[];
  final: string | null;
  /** The run that wrote the final plan. */
  finalBy?: string;
  todos: PlanTodo[];
  scope?: PlanScope;
  updatedAt: string;
  ledgerSeq?: number;
};

export type PlanTodoCounts = Record<PlanTodoStatus, number>;

export function emptyThreadPlan(threadId: string): ThreadPlan {
  return {
    threadId,
    goal: '',
    notes: [],
    decisions: [],
    final: null,
    todos: [],
    updatedAt: new Date().toISOString(),
    ledgerSeq: 0,
  };
}

export function isThreadPlanEmpty(
  plan: ThreadPlan | null | undefined,
): boolean {
  if (!plan) return true;
  return (
    !plan.goal.trim() &&
    plan.notes.length === 0 &&
    plan.decisions.length === 0 &&
    !plan.final?.trim() &&
    plan.todos.length === 0
  );
}

export function planTodoCounts(plan: ThreadPlan): PlanTodoCounts {
  const counts: PlanTodoCounts = {
    pending: 0,
    in_progress: 0,
    completed: 0,
    dropped: 0,
  };
  for (const todo of plan.todos) {
    counts[todo.status] += 1;
  }
  return counts;
}

/**
 * The todos of the scope, or null when there is none. A scope whose todos are
 * all gone still limits its run: to none, not to the whole list.
 */
export function planScopedTodos(plan: ThreadPlan | null | undefined): PlanTodo[] | null {
  if (!plan?.scope) return null;
  const { all, runId, todoIds } = plan.scope;
  const todos = all
    ? plan.todos
    : plan.todos.filter((todo) => todoIds.includes(todo.id));
  return todos.length > 0 || runId ? todos : null;
}

export function isOpenTodo(todo: PlanTodo): boolean {
  return todo.status === 'pending' || todo.status === 'in_progress';
}

/** The steps left to do: of the scope when there is one, else of the whole list. */
export function planOpenTodos(plan: ThreadPlan): PlanTodo[] {
  return (planScopedTodos(plan) ?? plan.todos).filter(isOpenTodo);
}

/**
 * The part of the plan that a run works on; null when it works on none of it.
 * A chat's plan outlives the request it was made for, so this rests on what
 * the run did or said: the scope it named, or else the steps it wrote or
 * started. Finishing, dropping and noting are bookkeeping. The goal is the
 * run's when it set the goal, or named a scope of steps from the run that did.
 */
export function planOfRun(plan: ThreadPlan, runId: string): ThreadPlan | null {
  const named = plan.scope?.runId === runId ? planScopedTodos(plan) : null;
  const todos = plan.todos.filter(
    (todo) =>
      named?.includes(todo) ||
      isWorkedOn(todo, runId) ||
      (!named && (todo.by === runId || todo.startedBy === runId)),
  );
  const servesGoal = (todo: PlanTodo) => todo.by === plan.goalBy;
  const namedGoal = plan.scope?.all
    ? named?.some(servesGoal)
    : named?.length && named.every(servesGoal);
  const goal = plan.goalBy === runId || namedGoal ? plan.goal : '';
  return todos.length > 0 || goal.trim() ? { ...plan, goal, todos } : null;
}

/** The step that a run is at. One that an earlier run left in progress is nobody's. */
export function isWorkedOn(todo: PlanTodo, runId: string): boolean {
  return todo.status === 'in_progress' && todo.startedBy === runId;
}

/**
 * The open steps to ask a run about, once, before it ends. Without a scope of
 * its own these are its steps, and the rest of any earlier list it started a
 * step of: whether the request covers that rest, only the run can say. A
 * scope that an earlier request set around the started step still limits it.
 */
export function planStepsToSettle(plan: ThreadPlan, runId: string): PlanTodo[] {
  const mine = planOfRun(plan, runId)?.todos.filter(isOpenTodo) ?? [];
  if (plan.scope?.runId === runId) return mine;
  const started = plan.todos.filter((todo) => todo.startedBy === runId);
  const lists = new Set(started.map((todo) => todo.by));
  const earlier = planScopedTodos(plan);
  const limit = started.some((todo) => earlier?.includes(todo)) ? earlier : null;
  return plan.todos.filter(
    (todo) =>
      mine.includes(todo) ||
      (isOpenTodo(todo) &&
        lists.has(todo.by) &&
        (!limit || limit.includes(todo))),
  );
}

/**
 * True when a locked plan still has pending or in-progress todos the
 * current request covers: within the scope when one is recorded, else the
 * whole list.
 */
export function planHasOpenWork(
  plan: ThreadPlan | null | undefined,
): boolean {
  return plan?.final?.trim() ? planOpenTodos(plan).length > 0 : false;
}

/**
 * Latest plan written at or before keepThroughSeq. Empty if every revision
 * is newer than the rewind point.
 */
export function selectPlanForRewind(
  revisions: ThreadPlan[],
  keepThroughSeq: number,
  threadId: string,
): ThreadPlan {
  let selected: ThreadPlan | null = null;
  for (const revision of revisions) {
    if ((revision.ledgerSeq ?? 0) <= keepThroughSeq) {
      selected = revision;
    }
  }
  return selected ?? emptyThreadPlan(threadId);
}

const TODO_MARKS: Record<PlanTodoStatus, string> = {
  pending: ' ',
  in_progress: '>',
  completed: 'x',
  dropped: '-',
};

function todoLine(todo: PlanTodo): string {
  const why = todo.status === 'dropped' ? ` (dropped: ${todo.reason})` : '';
  return `- [${TODO_MARKS[todo.status]}] ${todo.content}${why}`;
}

/** Goal, decisions and steps, for a reader who only judges the result. */
export function formatPlanForReview(plan: ThreadPlan): string {
  return [
    plan.goal.trim() ? `Goal: ${plan.goal.trim()}` : '',
    ...plan.decisions.map((decision) => `Decided: ${decision.text}`),
    ...plan.todos.map(todoLine),
  ]
    .filter(Boolean)
    .join('\n');
}

const CONTINUE_WITH_SCOPE =
  'record what it covers with todo scope (all=true for the whole plan)';

/** `runId`: the run that reads the plan as a tool's result. Without it, a run is about to start, and the whole plan is from before. */
export function formatThreadPlanForPrompt(
  plan: ThreadPlan,
  runId?: string,
): string {
  const taken = runId === undefined ? null : planOfRun(plan, runId);
  const open = plan.todos.some(isOpenTodo);
  const named = runId !== undefined && plan.scope?.runId === runId;
  const isEarlier = (todo: PlanTodo) =>
    runId !== undefined &&
    !named &&
    isOpenTodo(todo) &&
    !taken?.todos.includes(todo);
  const earlierFinal = runId !== undefined && plan.finalBy !== runId;
  const earlierGoal =
    runId !== undefined && Boolean(plan.goal.trim()) && !taken?.goal;

  const intro =
    runId === undefined || (open && !taken?.todos.length)
      ? `Made for an earlier request. Follow it only if the current request continues it${open ? `: then first ${CONTINUE_WITH_SCOPE}. If not, leave its open todos alone` : ''}.`
      : [
          'Brief for THIS thread.',
          ...(plan.final && !earlierFinal
            ? ['Final plan is what to build.']
            : []),
          'Open todos are remaining work.',
          ...(plan.todos.some(isEarlier)
            ? [
                `Todos marked "earlier request" are not, unless the current request covers them: then ${CONTINUE_WITH_SCOPE}.`,
              ]
            : []),
        ].join(' ');
  const parts: string[] = ['# Thread plan', intro];

  if (earlierGoal) {
    parts.push(
      '',
      '## Goal of an earlier request',
      plan.goal.trim(),
      '(If it is also the goal of the current request, set it again with plan set_goal.)',
    );
  } else if (plan.goal.trim()) {
    parts.push('', '## Goal', plan.goal.trim());
  }

  if (plan.decisions.length > 0) {
    parts.push('', '## Decisions');
    for (const decision of plan.decisions) {
      parts.push(`- ${decision.text}`);
    }
  }
  const locked = Boolean(plan.final?.trim());
  if (locked) {
    parts.push(
      '',
      earlierFinal
        ? '## Final plan of an earlier request (only for a request that continues it)'
        : '## Final plan',
      plan.final?.trim() ?? '',
    );
  } else {
    const notes = plan.notes.slice(-MAX_PLAN_PROMPT_NOTES);
    if (notes.length > 0) {
      parts.push('', '## Journal');
      for (const note of notes) {
        parts.push(`- [${note.kind}] ${note.text}`);
      }
    }
  }

  if (plan.todos.length > 0) {
    const scoped = planScopedTodos(plan);
    const inScope = new Set((scoped ?? []).map((todo) => todo.id));
    parts.push('', '## Todos');
    if (scoped && named) {
      parts.push(
        plan.scope?.all
          ? `The current request covers the whole plan (${plan.scope.label}).`
          : `Scope of the current request: ${plan.scope?.label || 'the items marked'} (items marked "in scope"). Work only on those. When they are done, stop and say which plan items remain; do not start them unless the user asks.`,
      );
    } else if (scoped && !plan.scope?.all) {
      parts.push(
        `An earlier request covered only: ${plan.scope?.label || 'the items marked'} (items marked "in its scope").`,
      );
    }
    for (const todo of plan.todos) {
      const marks = [
        `id ${todo.id}`,
        ...(isEarlier(todo) ? ['earlier request'] : []),
        ...(inScope.has(todo.id) && !plan.scope?.all
          ? [named ? 'in scope' : 'in its scope']
          : []),
      ];
      parts.push(`${todoLine(todo)} (${marks.join(', ')})`);
    }
  }

  return parts.join('\n');
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

export function parseNoteKind(value: unknown): PlanNoteKind {
  if (value === 'approach' || value === 'constraint' || value === 'note') {
    return value;
  }
  return 'note';
}

/** A status a step can be given without a reason; anything else counts as still to do. */
export function parseTodoStatus(value: unknown): Exclude<PlanTodoStatus, 'dropped'> {
  return value === 'in_progress' || value === 'completed' ? value : 'pending';
}

function parseNotes(value: unknown): PlanNote[] {
  if (!Array.isArray(value)) return [];
  const notes: PlanNote[] = [];
  for (const item of value) {
    const rec = asRecord(item);
    if (!rec) continue;
    const id = typeof rec.id === 'string' ? rec.id.trim() : '';
    const text = typeof rec.text === 'string' ? rec.text.trim() : '';
    if (!id || !text) continue;
    notes.push({
      id,
      at: typeof rec.at === 'string' ? rec.at : '',
      kind: parseNoteKind(rec.kind),
      text,
    });
  }
  return notes.slice(-MAX_PLAN_NOTES);
}

function parseDecisions(value: unknown): PlanDecision[] {
  if (!Array.isArray(value)) return [];
  const decisions: PlanDecision[] = [];
  for (const item of value) {
    const rec = asRecord(item);
    if (!rec) continue;
    const id = typeof rec.id === 'string' ? rec.id.trim() : '';
    const text = typeof rec.text === 'string' ? rec.text.trim() : '';
    if (!id || !text) continue;
    decisions.push({
      id,
      at: typeof rec.at === 'string' ? rec.at : '',
      text,
    });
  }
  return decisions.slice(-MAX_PLAN_DECISIONS);
}

function parseTodos(value: unknown): PlanTodo[] {
  if (!Array.isArray(value)) return [];
  const todos: PlanTodo[] = [];
  for (const item of value) {
    const rec = asRecord(item);
    if (!rec) continue;
    const id = typeof rec.id === 'string' ? rec.id.trim() : '';
    const content = typeof rec.content === 'string' ? rec.content.trim() : '';
    if (!id || !content) continue;
    const reason = typeof rec.reason === 'string' ? rec.reason.trim() : '';
    const step = {
      id,
      content,
      ...(typeof rec.by === 'string' ? { by: rec.by } : {}),
      ...(typeof rec.startedBy === 'string' ? { startedBy: rec.startedBy } : {}),
    };
    todos.push(
      rec.status === 'dropped' && reason
        ? { ...step, status: 'dropped', reason }
        : { ...step, status: parseTodoStatus(rec.status) },
    );
  }
  return todos.slice(0, MAX_PLAN_TODOS);
}

function parseScope(value: unknown): PlanScope | undefined {
  const rec = asRecord(value);
  if (!rec || !Array.isArray(rec.todoIds)) return undefined;
  const todoIds = rec.todoIds
    .filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
    .map((id) => id.trim())
    .slice(0, MAX_PLAN_TODOS);
  const all = rec.all === true;
  if (todoIds.length === 0 && !all && typeof rec.runId !== 'string')
    return undefined;
  const label = typeof rec.label === 'string' ? rec.label.trim().slice(0, MAX_PLAN_SCOPE_LABEL_CHARS) : '';
  return {
    ...(typeof rec.runId === 'string' ? { runId: rec.runId } : {}),
    label,
    ...(all ? { all } : {}),
    todoIds,
  };
}

/** Reconstruct a plan from disk/SSE. Corrupt payloads become empty. */
export function parseThreadPlan(raw: unknown, threadId: string): ThreadPlan {
  const empty = emptyThreadPlan(threadId);
  const rec = asRecord(raw);
  if (!rec) return empty;
  const goal = typeof rec.goal === 'string' ? rec.goal : '';
  const final =
    typeof rec.final === 'string' && rec.final.trim() ? rec.final : null;
  const scope = parseScope(rec.scope);
  return {
    threadId,
    goal,
    ...(typeof rec.goalBy === 'string' ? { goalBy: rec.goalBy } : {}),
    notes: parseNotes(rec.notes),
    decisions: parseDecisions(rec.decisions),
    final,
    ...(typeof rec.finalBy === 'string' ? { finalBy: rec.finalBy } : {}),
    todos: parseTodos(rec.todos),
    ...(scope ? { scope } : {}),
    updatedAt:
      typeof rec.updatedAt === 'string' ? rec.updatedAt : empty.updatedAt,
    ledgerSeq:
      typeof rec.ledgerSeq === 'number' && Number.isFinite(rec.ledgerSeq)
        ? rec.ledgerSeq
        : 0,
  };
}
