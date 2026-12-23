/**
 * Host `plan` / `todo` tools for in-run task lists (live state, never aged out).
 */

import { randomUUID } from 'node:crypto';
import {
  parseTodoStatus,
  parseNoteKind,
  MAX_PLAN_DECISIONS,
  MAX_PLAN_SCOPE_LABEL_CHARS,
  MAX_PLAN_FINAL_CHARS,
  MAX_PLAN_GOAL_CHARS,
  MAX_PLAN_NOTE_CHARS,
  MAX_PLAN_NOTES,
  MAX_PLAN_TODO_CHARS,
  MAX_PLAN_TODOS,
  emptyThreadPlan,
  formatThreadPlanForPrompt,
  isOpenTodo,
  planScopedTodos,
  type PlanAction,
  type PlanNoteKind,
  type PlanScope,
  type PlanTodo,
  type ThreadPlan,
} from '@agent/agent-models';

import { LIVE_STATE_TRAITS } from './traits';
import { BOTH_GLOBAL, type Tool } from './types';

type PlanStore = {
  read: () => Promise<ThreadPlan>;
  write: (plan: ThreadPlan) => Promise<ThreadPlan>;
};

type PlanActionInput = {
  action: PlanAction;
  text?: string;
  kind?: PlanNoteKind;
};

type TodoScopeInput = { label: string; items: string[]; all: boolean };

/** Steps by id: what is finished, what is worked on now, what will not be done. */
type TodoProgress = {
  done?: string[];
  start?: string;
  drop?: Array<{ id: string; reason: string }>;
};

type TodoUpdateInput = TodoProgress & {
  merge: boolean;
  todos: Array<{
    id?: string;
    content: string;
    status?: ReturnType<typeof parseTodoStatus>;
  }>;
  scope?: TodoScopeInput;
};

/** `notes`: what the model should know about the change, said back with the plan. */
type PlanMutation =
  | { ok: true; plan: ThreadPlan; notes?: string[] }
  | { ok: false; error: string };

function nowIso(): string {
  return new Date().toISOString();
}

function clip(text: string, max: number): string {
  const trimmed = text.trim();
  if (trimmed.length <= max) return trimmed;
  return trimmed.slice(0, max);
}

function newId(prefix: string): string {
  return `${prefix}_${randomUUID().slice(0, 8)}`;
}

/** `t1`, `t2`, …: short, so a tick costs little, and never one of `taken`. */
function freshIds(taken: Iterable<string>): () => string {
  let last = Math.max(
    0,
    ...[...taken].map((id) => Number(/^t(\d+)$/.exec(id)?.[1] ?? 0)),
  );
  return () => `t${++last}`;
}

function parseAction(value: unknown): PlanAction | null {
  if (
    value === 'set_goal' ||
    value === 'note' ||
    value === 'decide' ||
    value === 'finalize' ||
    value === 'revise' ||
    value === 'clear'
  ) {
    return value;
  }
  return null;
}

/** Says which steps a change took off the list, so that none is lost unnoticed. */
function goneNote(gone: PlanTodo[]): string[] {
  if (gone.length === 0) return [];
  const names = gone.map((todo) => `${todo.id} was "${todo.content}"`);
  return [
    `no longer on the list: ${names.join('; ')}. Write a step again, with a new id, if it is still to do`,
  ];
}

/** The steps of `before` that `after` no longer has. Two steps can share a text ("npm test passes"), so each one counts. */
function goneSteps(before: PlanTodo[], after: PlanTodo[]): PlanTodo[] {
  const left = [...after];
  const take = (same: (todo: PlanTodo) => boolean) => {
    const at = left.findIndex(same);
    return at >= 0 && left.splice(at, 1).length > 0;
  };
  return before
    .filter(
      ({ id, content }) =>
        !take((todo) => todo.id === id && todo.content === content),
    )
    .filter(({ content }) => !take((todo) => todo.content === content));
}

export function applyPlanAction(
  plan: ThreadPlan,
  input: PlanActionInput,
  runId: string,
): PlanMutation {
  const at = nowIso();
  const cleared = goneNote(plan.todos.filter(isOpenTodo));
  if (input.action === 'clear') {
    return { ok: true, plan: emptyThreadPlan(plan.threadId), notes: cleared };
  }

  if (input.action === 'set_goal') {
    const goal = clip(input.text ?? '', MAX_PLAN_GOAL_CHARS);
    if (!goal) return { ok: false, error: 'set_goal needs text.' };
    return {
      ok: true,
      plan: {
        ...plan,
        goal,
        goalBy: runId,
        updatedAt: at,
      },
    };
  }

  if (input.action === 'note') {
    const text = clip(input.text ?? '', MAX_PLAN_NOTE_CHARS);
    if (!text) return { ok: false, error: 'note needs text.' };
    const notes = [
      ...plan.notes,
      {
        id: newId('n'),
        at,
        kind: input.kind ?? 'note',
        text,
      },
    ].slice(-MAX_PLAN_NOTES);
    return { ok: true, plan: { ...plan, notes, updatedAt: at } };
  }

  if (input.action === 'decide') {
    const text = clip(input.text ?? '', MAX_PLAN_NOTE_CHARS);
    if (!text) return { ok: false, error: 'decide needs text.' };
    const decisions = [
      ...plan.decisions,
      { id: newId('d'), at, text },
    ].slice(-MAX_PLAN_DECISIONS);
    return { ok: true, plan: { ...plan, decisions, updatedAt: at } };
  }

  if (input.action === 'finalize') {
    const text = clip(input.text ?? '', MAX_PLAN_FINAL_CHARS);
    if (!text) {
      return {
        ok: false,
        error:
          'finalize needs the complete plan text (goal, locked decisions, files, steps).',
      };
    }

    const { scope, ...rest } = plan;
    const ended =
      scope?.runId === runId
        ? [
            `the scope "${scope.label}" ended with the old steps. Write the new ones, then name the scope again`,
          ]
        : [];
    return {
      ok: true,
      plan: { ...rest, final: text, finalBy: runId, todos: [], updatedAt: at },
      notes: [...cleared, ...ended],
    };
  }

  const text = clip(input.text ?? '', MAX_PLAN_FINAL_CHARS);
  if (!text) return { ok: false, error: 'revise needs the updated final plan.' };
  if (!plan.final) {
    return {
      ok: false,
      error: 'No final plan yet. Use finalize first, or set_goal / decide.',
    };
  }
  return {
    ok: true,
    plan: { ...plan, final: text, finalBy: runId, updatedAt: at },
  };
}

/** What the harness keeps of a step whatever its status becomes. */
function identity({ id, content, by, startedBy }: PlanTodo) {
  return {
    id,
    content,
    ...(by ? { by } : {}),
    ...(startedBy ? { startedBy } : {}),
  };
}

type StepInput = {
  id: string;
  content: string;
  status: ReturnType<typeof parseTodoStatus> | undefined;
};

/**
 * Which step of the list each written one is; undefined for a new one. This is
 * the one place that decides it: status, author and scope all follow from it.
 *
 * With `merge` a known id is the same step, also with another text: models
 * tick a step by sending it again, often reworded ("Verify" becomes "Verify:
 * blocked"). Not so when an earlier run closed that step: then its id is free
 * for a new one. When the list is replaced, ids start again at t1, so only
 * the text tells.
 */
function matchSteps(
  current: PlanTodo[],
  steps: StepInput[],
  merge: boolean,
  runId: string,
): Array<PlanTodo | undefined> {
  const free = new Set(current);
  const take = (same: (todo: PlanTodo) => boolean) => {
    const match = [...free].find(same);
    if (match) free.delete(match);
    return match;
  };
  const byId = steps.map((step) =>
    take(
      (todo) =>
        todo.id === step.id &&
        (todo.content === step.content ||
          (merge && (isOpenTodo(todo) || isOwn(todo, runId)))),
    ),
  );
  return steps.map(
    (step, i) =>
      byId[i] ??
      (merge && step.id
        ? undefined
        : take(
            (todo) =>
              todo.content === step.content &&
              // A step added without an id is not an old one that happens to read the same.
              (!merge || isOwn(todo, runId)),
          )),
  );
}

function isOwn(todo: PlanTodo, runId: string): boolean {
  return todo.by === runId || todo.startedBy === runId;
}

type WrittenSteps = {
  todos: PlanTodo[];
  /** The last step that the call lists as in progress. */
  started: string | undefined;
  /** The scope that was recorded, over the same steps. */
  scope: PlanScope | undefined;
  /** Steps that left the run's own scope because the new list does not have them. */
  leftScope: PlanTodo[];
};

/**
 * The list after steps were written: `merge` changes those listed, otherwise
 * they replace the list. Every step of the call ends up on the list, one with
 * an id that this call already used under a fresh id.
 */
function writeSteps(
  plan: ThreadPlan,
  input: TodoUpdateInput,
  runId: string,
): WrittenSteps | { error: string } {
  const current = plan.todos;
  const steps = input.todos.map((item) => ({
    id: item.id?.trim() ?? '',
    // A known id alone is enough to change a step's status.
    content:
      clip(item.content, MAX_PLAN_TODO_CHARS) ||
      (current.find((todo) => todo.id === item.id?.trim())?.content ?? ''),
    status: item.status,
  }));
  if (steps.some((step) => !step.content))
    return { error: 'Each new todo needs content.' };

  const matches = matchSteps(current, steps, input.merge, runId);
  const open = current.filter(isOpenTodo);
  // A list without some of the open steps is another list, and all of it is
  // this run's. One shared step among new ones proves nothing: many lists end
  // with the same check.
  const goesOn =
    input.merge ||
    (open.length > 0 &&
      open.every((todo) => matches.includes(todo)) &&
      (open.length > 1 || !matches.includes(undefined)));

  const given = new Set(steps.map((step) => step.id));
  const nextId = freshIds([...current.map((todo) => todo.id), ...given]);
  const byId = new Map(
    input.merge ? current.map((todo) => [todo.id, todo]) : [],
  );
  const used = new Set<string>();
  const newIds = new Map(
    input.merge ? current.map((todo) => [todo.id, todo.id]) : [],
  );
  let started: string | undefined;
  steps.forEach(({ id: asked, content, status }, i) => {
    const was = matches[i];
    const wanted = asked || (was && !given.has(was.id) ? was.id : '');
    const id = wanted && !used.has(wanted) ? wanted : nextId();
    used.add(id);
    if (was) newIds.set(was.id, id);
    // Written over a closed step, which is then gone from the list.
    else if (input.merge) newIds.delete(id);
    if (status === 'in_progress') started = id;

    const step = identity({
      ...(goesOn && was ? was : { by: runId }),
      id,
      content,
      status: 'pending',
    });
    // A step sent again unchanged keeps the status that the call leaves out,
    // or cannot say: there is no "dropped" to send.
    const unchanged =
      was?.id === id &&
      was.content === content &&
      (goesOn || isOwn(was, runId));
    byId.set(
      id,
      unchanged && was.status === 'dropped' && (!status || status === 'pending')
        ? { ...step, status: 'dropped', reason: was.reason }
        : unchanged && !status && was.status !== 'dropped'
          ? { ...step, status: was.status }
          : { ...step, status: status ?? 'pending' },
    );
  });
  if (byId.size > MAX_PLAN_TODOS)
    return { error: `At most ${MAX_PLAN_TODOS} todos. Nothing was changed.` };

  const ownScope = plan.scope?.runId === runId;
  const scope = ownScope || goesOn ? plan.scope : undefined;
  return {
    todos: [...byId.values()],
    started,
    scope: scope && {
      ...scope,
      todoIds: scope.todoIds
        .map((id) => newIds.get(id))
        .filter((id) => id !== undefined),
    },
    leftScope: current.filter(
      (todo) =>
        ownScope &&
        plan.scope?.todoIds.includes(todo.id) &&
        !newIds.has(todo.id),
    ),
  };
}

/** The scope a call names, and the items that match no step. */
function namedScope(
  todos: PlanTodo[],
  { label, items, all }: TodoScopeInput,
  runId: string,
): { scope: PlanScope | undefined; unmatched: string[] } {
  const name = clip(label, MAX_PLAN_SCOPE_LABEL_CHARS);
  if (all)
    return {
      scope: { runId, label: name || 'the whole plan', all, todoIds: [] },
      unmatched: [],
    };
  const unmatched: string[] = [];
  const ids = new Set<string>();
  for (const item of items) {
    const match =
      todos.find((todo) => todo.id === item) ??
      todos.find((todo) => todo.content.toLowerCase() === item.toLowerCase());
    if (match) ids.add(match.id);
    else unmatched.push(item);
  }
  return {
    scope: ids.size > 0 ? { runId, label: name, todoIds: [...ids] } : undefined,
    unmatched,
  };
}

export function applyTodoUpdate(
  plan: ThreadPlan,
  input: TodoUpdateInput,
  runId: string,
): PlanMutation {
  const { done = [], start, drop = [] } = input;
  const progress = done.length > 0 || start !== undefined || drop.length > 0;
  const writes =
    input.todos.length > 0 || (!input.merge && !input.scope && !progress);
  if (!writes && !input.scope && !progress)
    return {
      ok: false,
      error: 'Give todos to write steps, or done, start or drop with step ids.',
    };

  const written: WrittenSteps | { error: string } = writes
    ? writeSteps(plan, input, runId)
    : {
        todos: plan.todos,
        started: undefined,
        scope: plan.scope,
        leftScope: [],
      };
  if ('error' in written) return { ok: false, error: written.error };

  // The model names finished steps by the list it saw, not by what this call puts under the same id.
  const textOf = (todos: PlanTodo[], id: string) =>
    todos.find((todo) => todo.id === id)?.content;
  const rewritten = (id: string) => {
    const before = textOf(plan.todos, id);
    const after = textOf(written.todos, id);
    return before !== undefined && after !== undefined && before !== after;
  };
  const closes = (id: string) => done.includes(id) && !rewritten(id);
  const reasons = new Map(
    drop
      .filter(({ id }) => !rewritten(id))
      .map(({ id, reason }) => [id, reason]),
  );
  const has = (id: string) => written.todos.some((todo) => todo.id === id);
  const started = [start, written.started].find(
    (id) => id !== undefined && has(id) && !closes(id) && !reasons.has(id),
  );
  const closed = written.todos.map((todo): PlanTodo => {
    const step = identity(todo);
    const reason = reasons.get(todo.id);
    if (reason !== undefined) return { ...step, status: 'dropped', reason };
    if (closes(todo.id)) return { ...step, status: 'completed' };
    if (todo.id === started)
      return { ...step, startedBy: runId, status: 'in_progress' };
    return started !== undefined && todo.status === 'in_progress'
      ? { ...step, status: 'pending' }
      : todo;
  });

  const named = input.scope && namedScope(closed, input.scope, runId);
  const scope = named?.scope ?? written.scope;
  // Naming a scope takes over the step in it that an earlier run was at.
  const todos = closed.map((todo) =>
    todo.status === 'in_progress' &&
    (named?.scope?.all || named?.scope?.todoIds.includes(todo.id))
      ? { ...todo, startedBy: runId }
      : todo,
  );
  const { scope: _before, ...rest } = plan;
  const next: ThreadPlan = {
    ...rest,
    todos,
    ...(scope ? { scope } : {}),
    updatedAt: nowIso(),
  };
  const outside =
    started !== undefined &&
    scope?.runId === runId &&
    !planScopedTodos(next)?.some((todo) => todo.id === started);
  const reported = [
    ...new Set([
      ...done,
      ...(start !== undefined ? [start] : []),
      ...drop.map(({ id }) => id),
    ]),
  ];
  const unknown = [
    ...reported.filter((id) => !has(id)),
    ...(named?.unmatched ?? []),
  ];
  const notClosed = reported.filter((id) => id !== start && rewritten(id));
  const gone = goneSteps(plan.todos, todos);
  return {
    ok: true,
    plan: next,
    notes: [
      ...(unknown.length > 0
        ? [
            `no step matches ${unknown.map((item) => `"${item}"`).join(', ')}; use an id from the list`,
          ]
        : []),
      ...(notClosed.length > 0
        ? [
            `this call gave ${notClosed.join(', ')} another text, so it stands as written. Report it again if the new step is done`,
          ]
        : []),
      ...(outside
        ? [
            `${started} is outside the scope "${scope?.label}". If the user's current request covers it, change the scope. If not, leave it and name it as what remains`,
          ]
        : []),
      ...(!named?.scope && written.leftScope.length > 0
        ? [
            `the scope "${scope?.label}" no longer has ${written.leftScope.map((todo) => `"${todo.content}"`).join(', ')}, because the new list does not. Name the scope again with the steps that the request covers`,
          ]
        : []),
      // A new list may leave finished steps behind; a changed step may not vanish.
      ...goneNote(input.merge ? gone : gone.filter(isOpenTodo)),
    ],
  };
}

function textList(value: unknown): string[] {
  return Array.isArray(value)
    ? value
        .filter((item): item is string => typeof item === 'string')
        .map((item) => item.trim())
        .filter(Boolean)
    : [];
}

/** The progress part of a `todo` call. A dropped step without a reason is an error: the reason is the point. */
function parseProgress(
  args: Record<string, unknown>,
): TodoProgress | { error: string } {
  const drop: Array<{ id: string; reason: string }> = [];
  for (const item of Array.isArray(args.drop) ? args.drop : []) {
    const rec: Record<string, unknown> =
      item && typeof item === 'object' ? { ...item } : {};
    const id = typeof rec.id === 'string' ? rec.id.trim() : '';
    const reason =
      typeof rec.reason === 'string' ? clip(rec.reason, MAX_PLAN_TODO_CHARS) : '';
    if (!id || !reason) return { error: 'drop needs an id and a reason.' };
    drop.push({ id, reason });
  }
  const start = typeof args.start === 'string' ? args.start.trim() : '';
  return { done: textList(args.done), drop, ...(start ? { start } : {}) };
}

/** What a call misses to be understood; null when nothing. A misnamed list must not read as an empty one. */
function malformedTodoCall(
  args: Record<string, unknown>,
  parameters: string[],
): string | null {
  const unknown = Object.keys(args).filter((key) => !parameters.includes(key));
  // glm-5.3 sends the fields of scope beside it, so the answer shows both places.
  const shape =
    'Write steps as todos: [{"id":"t1","content":"…","status":"pending"}]. Name what the request covers as scope: {"label":"…","items":["t1"]}.';
  if (unknown.length > 0)
    return `todo has no parameter ${unknown.map((key) => `"${key}"`).join(', ')}. ${shape} Nothing was changed.`;
  if (args.todos !== undefined && !Array.isArray(args.todos))
    return `todos must be a list. ${shape} Nothing was changed.`;
  if (args.merge === false && args.todos === undefined)
    return `merge=false replaces the list, but the call has no todos. ${shape} Nothing was changed.`;
  return null;
}

function parseScopeArg(
  value: unknown,
): { scope?: TodoScopeInput } | { error: string } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  const rec: Record<string, unknown> = { ...value };
  const items = textList(rec.items);
  const all = rec.all === true;
  if (!all && items.length === 0)
    return {
      error:
        'scope needs items (step ids or their exact text) or all=true. Nothing was changed.',
    };
  return {
    scope: {
      label: typeof rec.label === 'string' ? rec.label : '',
      items,
      all,
    },
  };
}

export function createInMemoryPlanStore(threadId: string): PlanStore {
  let plan = emptyThreadPlan(threadId);
  return {
    read: async () => plan,
    write: async (next) => {
      plan = next;
      return plan;
    },
  };
}

/** The plan as the tool's result, with what the model should know about the change. */
function planReply(saved: ThreadPlan, runId: string, notes: string[] = []): string {
  return [
    formatThreadPlanForPrompt(saved, runId),
    ...notes.map((note) => `(${note})`),
  ].join('\n\n');
}

/** The parameters of `todo`, also what a call is checked against. */
const TODO_PARAMETERS = {
  merge: {
    type: 'boolean',
    description:
      'With todos. true = add or change the listed steps (default). false = replace the whole list.',
  },
  todos: {
    type: 'array',
    description:
      'Steps to write. Each is a result you can check, such as "Callers of parse() updated". The last one is the check.',
    items: {
      type: 'object',
      properties: {
        id: {
          type: 'string',
          description:
            'Your own short id for a new step, such as t1, or the id of a step to change.',
        },
        content: { type: 'string' },
        status: {
          type: 'string',
          enum: ['pending', 'in_progress', 'completed'],
        },
      },
      required: ['content'],
      additionalProperties: false,
    },
  },
  done: {
    type: 'array',
    items: { type: 'string' },
    description: 'Ids of the steps you finished.',
  },
  start: {
    type: 'string',
    description: 'Id of the step you work on now.',
  },
  drop: {
    type: 'array',
    description: 'Steps that will not be done, each with the reason.',
    items: {
      type: 'object',
      properties: {
        id: { type: 'string' },
        reason: { type: 'string' },
      },
      required: ['id', 'reason'],
      additionalProperties: false,
    },
  },
  scope: {
    type: 'object',
    description:
      'What the user\'s current request covers. Set it when they ask for part of the plan ("phase 2 only", "phases 1 and 2") or the whole plan (all=true). Change it when a new request covers other items. The list can then be empty.',
    properties: {
      label: {
        type: 'string',
        description: 'The user\'s words for it, e.g. "Phase 2".',
      },
      items: {
        type: 'array',
        items: { type: 'string' },
        description: 'Todo ids (shown in the plan) or exact todo text.',
      },
      all: {
        type: 'boolean',
        description: 'true when the request covers the whole plan.',
      },
    },
    required: ['label'],
    additionalProperties: false,
  },
};

export function createPlanTools(store: PlanStore): Tool[] {
  const planTool: Tool = {
    definition: {
      type: 'function',
      function: {
        name: 'plan',
        description:
          'Update this thread\'s plan journal. It works in Ask and Agent. Use set_goal, note and decide while you discuss. Use finalize with the complete plan when the user says implement, go or lock it. Use revise if they change a locked plan. Use clear only to start over.',
        parameters: {
          type: 'object',
          properties: {
            action: {
              type: 'string',
              enum: [
                'set_goal',
                'note',
                'approach',
                'constraint',
                'decide',
                'finalize',
                'revise',
                'clear',
              ],
              description:
                'set_goal, note (optional kind), decide, finalize, revise, or clear. approach/constraint are note kinds accepted as action for convenience.',
            },
            kind: {
              type: 'string',
              enum: ['note', 'approach', 'constraint'],
              description: 'For action=note. Defaults to note.',
            },
            text: {
              type: 'string',
              description:
                'Goal, journal line, locked decision, or the full final plan.',
            },
          },
          required: ['action'],
          additionalProperties: false,
        },
      },
    },
    guidance: {
      whenToUse: [
        'Non-trivial work: set the goal, journal approaches, lock decisions, then finalize before (or as) you implement.',
        'The user says implement, go, do it, or finalize — write the complete plan, then use todo.',
        'A decision or constraint must survive the next turns so you do not wander.',
      ],
      whenNotToUse: [
        'One-shot trivia, a single obvious edit, or a question you can answer without a plan.',
        'USER.md / MEMORY.md facts — that is memory.',
        'Repeating the same note already in the journal.',
      ],
      usage: [
        'Ask and Agent both use this tool. Do not wait for Ask mode to journal.',
        'finalize text must be the full plan (goal, decisions, files, steps), not "ok".',
        'After finalize, call todo with the work items, then execute against those todos.',
      ],
    },
    availability: BOTH_GLOBAL,
    traits: LIVE_STATE_TRAITS,
    risk: 'write',
    previewArgs: (args) => ({
      action: args.action,
      kind: args.kind,
      text: typeof args.text === 'string' ? args.text.slice(0, 80) : undefined,
    }),
    execute: async (args, ctx) => {
      const rawAction = args.action;
      const noteAction =
        rawAction === 'approach' || rawAction === 'constraint' || rawAction === 'note';
      const action = noteAction ? 'note' : parseAction(rawAction);
      if (!action) return 'Unknown plan action.';
      const kind = parseNoteKind(noteAction ? rawAction : args.kind);
      const current = await store.read();
      const result = applyPlanAction(current, {
        action,
        text: typeof args.text === 'string' ? args.text : undefined,
        kind,
      }, ctx.runId);
      if (!result.ok) return `Rejected: ${result.error}`;
      const saved = await store.write(result.plan);
      return planReply(saved, ctx.runId, result.notes);
    },
  };

  const todoTool: Tool = {
    definition: {
      type: 'function',
      function: {
        name: 'todo',
        description:
          'Keep this thread\'s list of steps. To write steps, give todos: merge=true changes the listed ones, merge=false replaces the list. To report progress, give only done, start or drop with step ids, in the same turn as your next tool call. One step is in progress at a time.',
        parameters: {
          type: 'object',
          properties: TODO_PARAMETERS,
          additionalProperties: false,
        },
      },
    },
    guidance: {
      whenToUse: [
        'You finished or started a step: report it together with your next tool call.',
        'The work has several parts: write them as steps before the first edit.',
      ],
      whenNotToUse: [
        'A question, or one small edit.',
        'A problem you noticed that the goal does not need: name it in the report instead.',
      ],
      usage: [
        'Put every part of the request on the list, in the user\'s words.',
        'Do not end the run with open steps in the current scope: finish them, or drop them with a reason.',
        'When the user asks for part of the plan, set scope to exactly those items and do only them. When they are done, stop and list what remains. Never widen the scope yourself.',
      ],
    },
    availability: BOTH_GLOBAL,
    traits: LIVE_STATE_TRAITS,
    risk: 'write',
    previewArgs: (args) => ({
      ...(Array.isArray(args.todos)
        ? { merge: args.merge, todos: args.todos.length }
        : {}),
      ...(args.done ? { done: args.done } : {}),
      ...(args.start ? { start: args.start } : {}),
      ...(args.drop ? { drop: args.drop } : {}),
      ...(args.scope && typeof args.scope === 'object' ? { scope: (args.scope as { label?: unknown }).label } : {}),
    }),
    execute: async (args, ctx) => {
      const malformed = malformedTodoCall(
        args,
        Object.keys(TODO_PARAMETERS),
      );
      if (malformed) return `Rejected: ${malformed}`;
      const merge = args.merge !== false;
      const rawTodos = Array.isArray(args.todos) ? args.todos : [];
      const todos: TodoUpdateInput['todos'] = [];
      for (const item of rawTodos) {
        const rec: Record<string, unknown> =
          item && typeof item === 'object' ? { ...item } : {};
        todos.push({
          id: typeof rec.id === 'string' ? rec.id : undefined,
          content: typeof rec.content === 'string' ? rec.content : '',
          status: rec.status === undefined ? undefined : parseTodoStatus(rec.status),
        });
      }
      const progress = parseProgress(args);
      if ('error' in progress) return `Rejected: ${progress.error}`;
      const scope = parseScopeArg(args.scope);
      if ('error' in scope) return `Rejected: ${scope.error}`;
      const current = await store.read();
      const result = applyTodoUpdate(current, {
        merge,
        todos,
        ...progress,
        ...scope,
      }, ctx.runId);
      if (!result.ok) return `Rejected: ${result.error}`;
      const saved = await store.write(result.plan);
      return planReply(saved, ctx.runId, result.notes);
    },
  };

  return [planTool, todoTool];
}
