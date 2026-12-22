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
export type PlanTodo = { id: string; content: string } & (
  | { status: 'pending' | 'in_progress' | 'completed' }
  | { status: 'dropped'; reason: string }
);
export type PlanTodoStatus = PlanTodo['status'];

export type PlanScope = {
  label: string;
  todoIds: string[];
};

export type ThreadPlan = {
  threadId: string;
  goal: string;
  notes: PlanNote[];
  decisions: PlanDecision[];
  final: string | null;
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
 * The todos the current request covers, or null when no scope is recorded
 * (or none of its todos still exist).
 */
export function planScopedTodos(plan: ThreadPlan | null | undefined): PlanTodo[] | null {
  const ids = plan?.scope?.todoIds;
  if (!plan || !ids || ids.length === 0) return null;
  const wanted = new Set(ids);
  const todos = plan.todos.filter((todo) => wanted.has(todo.id));
  return todos.length > 0 ? todos : null;
}

/** A scope is recorded and some of its todos still exist. */
export function isPlanScoped(plan: ThreadPlan | null | undefined): boolean {
  return planScopedTodos(plan) !== null;
}

export function isOpenTodo(todo: PlanTodo): boolean {
  return todo.status === 'pending' || todo.status === 'in_progress';
}

/** The steps left to do that the current request covers: the scope when one is recorded, else the whole list. */
export function planOpenTodos(plan: ThreadPlan): PlanTodo[] {
  return (planScopedTodos(plan) ?? plan.todos).filter(isOpenTodo);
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

export function formatThreadPlanForPrompt(plan: ThreadPlan): string {
  const parts: string[] = [
    '# Thread plan',
    'Brief for THIS thread. Final plan is what to build. Open todos are remaining work.',
  ];

  if (plan.goal.trim()) {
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
    parts.push('', '## Final plan', plan.final?.trim() ?? '');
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
    if (scoped) {
      parts.push(
        `Scope of the current request: ${plan.scope!.label || 'the items marked'} (items marked "in scope"). Work only on those. When they are done, stop and say which plan items remain; do not start them unless the user asks.`,
      );
    }
    for (const todo of plan.todos) {
      parts.push(`${todoLine(todo)} (id ${todo.id}${inScope.has(todo.id) ? ', in scope' : ''})`);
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
    todos.push(
      rec.status === 'dropped' && reason
        ? { id, content, status: 'dropped', reason }
        : { id, content, status: parseTodoStatus(rec.status) },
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
  if (todoIds.length === 0) return undefined;
  const label = typeof rec.label === 'string' ? rec.label.trim().slice(0, MAX_PLAN_SCOPE_LABEL_CHARS) : '';
  return { label, todoIds };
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
    notes: parseNotes(rec.notes),
    decisions: parseDecisions(rec.decisions),
    final,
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
