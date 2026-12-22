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
  type PlanAction,
  type PlanNoteKind,
  type PlanScope,
  type PlanTodo,
  type ThreadPlan,
  type ToolContext,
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

type TodoScopeInput = { label: string; items?: string[]; all?: boolean };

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

type PlanMutation =
  | { ok: true; plan: ThreadPlan }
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

/** `t1`, `t2`, …: short, so a tick costs little, and never one the plan already used. */
function todoIds(existing: PlanTodo[]): () => string {
  let last = Math.max(
    0,
    ...existing.map((todo) => Number(/^t(\d+)$/.exec(todo.id)?.[1] ?? 0)),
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

function coerceOneInProgress(todos: PlanTodo[]): PlanTodo[] {
  let seen = false;
  const next: PlanTodo[] = [];
  for (let i = todos.length - 1; i >= 0; i--) {
    const todo = todos[i];
    if (todo.status !== 'in_progress') {
      next.push(todo);
      continue;
    }
    if (seen) {
      next.push({ ...todo, status: 'pending' });
      continue;
    }
    seen = true;
    next.push(todo);
  }
  next.reverse();
  return next;
}

export function applyPlanAction(
  plan: ThreadPlan,
  input: PlanActionInput,
): PlanMutation {
  const at = nowIso();
  if (input.action === 'clear') {
    return { ok: true, plan: emptyThreadPlan(plan.threadId) };
  }

  if (input.action === 'set_goal') {
    const goal = clip(input.text ?? '', MAX_PLAN_GOAL_CHARS);
    if (!goal) return { ok: false, error: 'set_goal needs text.' };
    return {
      ok: true,
      plan: { ...plan, goal, updatedAt: at },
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

    const { scope: _scope, ...rest } = plan;
    return {
      ok: true,
      plan: { ...rest, final: text, todos: [], updatedAt: at },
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
  return { ok: true, plan: { ...plan, final: text, updatedAt: at } };
}

function nextScope(
  todos: PlanTodo[],
  previous: PlanScope | undefined,
  input: TodoScopeInput | undefined,
): { scope: PlanScope | undefined; unmatched: string[] } {
  if (!input) {
    if (!previous) return { scope: undefined, unmatched: [] };
    const kept = previous.todoIds.filter((id) => todos.some((todo) => todo.id === id));
    return { scope: kept.length > 0 ? { ...previous, todoIds: kept } : undefined, unmatched: [] };
  }
  const label = clip(input.label ?? '', MAX_PLAN_SCOPE_LABEL_CHARS);
  if (input.all) {
    return { scope: todos.length > 0 ? { label: label || 'The whole plan', todoIds: todos.map((todo) => todo.id) } : undefined, unmatched: [] };
  }
  const ids: string[] = [];
  const unmatched: string[] = [];
  for (const raw of input.items ?? []) {
    const item = raw.trim();
    if (!item) continue;
    const match =
      todos.find((todo) => todo.id === item) ??
      todos.find((todo) => todo.content.trim().toLowerCase() === item.toLowerCase());
    if (match) {
      if (!ids.includes(match.id)) ids.push(match.id);
    } else {
      unmatched.push(item);
    }
  }
  return { scope: ids.length > 0 ? { label, todoIds: ids } : previous, unmatched };
}

function withScope(plan: ThreadPlan, scope: PlanScope | undefined): ThreadPlan {
  const { scope: _old, ...rest } = plan;
  return scope ? { ...rest, scope } : rest;
}

/** The list after steps were written: `merge` changes those listed, otherwise they replace the list. */
function writeSteps(
  current: PlanTodo[],
  input: TodoUpdateInput,
): PlanTodo[] | { error: string } {
  if (input.todos.length > MAX_PLAN_TODOS)
    return { error: `At most ${MAX_PLAN_TODOS} todos.` };
  const nextId = todoIds(current);
  const incoming: PlanTodo[] = [];
  for (const item of input.todos) {
    const content = clip(item.content, MAX_PLAN_TODO_CHARS);
    if (!content) continue;
    incoming.push({
      id: item.id?.trim() || nextId(),
      content,
      status: item.status ?? 'pending',
    });
  }
  if (input.todos.length > 0 && incoming.length === 0)
    return { error: 'Each todo needs content.' };
  if (!input.merge) return incoming;
  const byId = new Map(
    [...current, ...incoming].map((todo) => [todo.id, todo]),
  );
  return [...byId.values()];
}

function reportProgress(
  todos: PlanTodo[],
  { done = [], start, drop = [] }: TodoProgress,
): { todos: PlanTodo[]; unknown: string[] } {
  const reasons = new Map(drop.map(({ id, reason }) => [id, reason]));
  const known = new Set(todos.map((todo) => todo.id));
  return {
    todos: todos.map((todo): PlanTodo => {
      const { id, content } = todo;
      const reason = reasons.get(id);
      if (reason !== undefined)
        return { id, content, status: 'dropped', reason };
      if (done.includes(id)) return { id, content, status: 'completed' };
      if (id === start) return { id, content, status: 'in_progress' };
      return start !== undefined && known.has(start) && todo.status === 'in_progress'
        ? { id, content, status: 'pending' }
        : todo;
    }),
    unknown: [...done, ...(start ? [start] : []), ...reasons.keys()].filter(
      (id) => !known.has(id),
    ),
  };
}

export function applyTodoUpdate(
  plan: ThreadPlan,
  input: TodoUpdateInput,
): PlanMutation & { unmatched?: string[] } {
  const progress = Boolean(
    input.done?.length || input.start || input.drop?.length,
  );
  const writes =
    input.todos.length > 0 || (!input.merge && !input.scope && !progress);
  if (!writes && !input.scope && !progress)
    return {
      ok: false,
      error: 'Give todos to write steps, or done, start or drop with step ids.',
    };

  const written = writes ? writeSteps(plan.todos, input) : plan.todos;
  if ('error' in written) return { ok: false, error: written.error };
  const reported = reportProgress(written, input);
  const todos = coerceOneInProgress(reported.todos).slice(0, MAX_PLAN_TODOS);
  const next = nextScope(todos, plan.scope, input.scope);
  const unmatched = [...reported.unknown, ...next.unmatched];
  return {
    ok: true,
    plan: withScope({ ...plan, todos, updatedAt: nowIso() }, next.scope),
    ...(unmatched.length > 0 ? { unmatched } : {}),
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

function parseScopeArg(value: unknown): TodoScopeInput | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const rec = value as Record<string, unknown>;
  const items = Array.isArray(rec.items)
    ? rec.items.filter((item): item is string => typeof item === 'string')
    : undefined;
  const all = rec.all === true;
  if (!all && (!items || items.length === 0)) return undefined;
  return {
    label: typeof rec.label === 'string' ? rec.label : '',
    ...(items ? { items } : {}),
    ...(all ? { all } : {}),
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
    execute: async (args) => {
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
      });
      if (!result.ok) return `Rejected: ${result.error}`;
      const saved = await store.write(result.plan);
      return formatThreadPlanForPrompt(saved);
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
          properties: {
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
                    description: 'Id of a step to change. Omit to create one.',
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
          },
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
    execute: async (args, _ctx: ToolContext) => {
      const merge = args.merge !== false;
      const rawTodos = Array.isArray(args.todos) ? args.todos : [];
      const todos: TodoUpdateInput['todos'] = [];
      for (const item of rawTodos) {
        if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
        const rec = item as Record<string, unknown>;
        if (typeof rec.content !== 'string') continue;
        todos.push({
          id: typeof rec.id === 'string' ? rec.id : undefined,
          content: rec.content,
          status: parseTodoStatus(rec.status),
        });
      }
      const progress = parseProgress(args);
      if ('error' in progress) return `Rejected: ${progress.error}`;
      const scope = parseScopeArg(args.scope);
      const current = await store.read();
      const result = applyTodoUpdate(current, {
        merge,
        todos,
        ...progress,
        ...(scope ? { scope } : {}),
      });
      if (!result.ok) return `Rejected: ${result.error}`;
      const saved = await store.write(result.plan);
      const unmatched = result.unmatched
        ? `\n\n(no step matches ${result.unmatched.map((item) => `"${item}"`).join(', ')}; use an id from the list)`
        : '';
      return `${formatThreadPlanForPrompt(saved)}${unmatched}`;
    },
  };

  return [planTool, todoTool];
}
