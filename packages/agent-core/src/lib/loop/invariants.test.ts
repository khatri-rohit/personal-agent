/**
 * Harness invariants over a reacting model.
 *
 * Scripted replays pin what the loop does for a fixed script; they cannot
 * show feedback loops, because a script never reacts to what the harness
 * did. The model here does: it works a fake workspace with planted facts,
 * re-reads whatever it needs that is no longer in view, can repeat a
 * search, delegate, edit and run a check. Each invariant is a property the
 * harness promises, measured on the trace of such runs.
 *
 * Invariants the current code does not meet yet are `it.fails`: the test
 * passes while the property is broken and fails once a fix lands, which
 * forces the marker to be removed.
 */
import type { ChatCompletionMessageParam } from 'openai/resources/chat/completions';
import { describe, expect, it } from 'vitest';

import {
  childAllocation,
  compactionMarks,
  contextBudgetForWindow,
  DEFAULT_HARNESS_FLAGS,
  hardCapTokens,
  isResumableStop,
  type ModelTurn,
  type PendingToolCall,
  type TraceEvent,
  windowGuardTokens,
} from '@agent/agent-models';

import { RESHAPE_PAYBACK_SHARE } from '../context/reshape-cost';
import { record_finding } from '../tools/record-finding';
import { createToolRegistry } from '../tools/registry';
import type { Tool } from '../tools/types';
import { runLoop } from './loop';
import type { ModelCallFn, RunLoopConfig } from './types';

// ---------------------------------------------------------------- workspace

type Workspace = Map<string, string>;

/**
 * `files` files of about `chars` characters. File i has a searchable anchor
 * on line 2 and its fact (FACT-i) on line 7, so a search finds where a fact
 * is but only a read shows it.
 */
function workspace(files: number, chars: number): Workspace {
  const out: Workspace = new Map();
  for (let i = 1; i <= files; i++) {
    const lines = Array.from({ length: Math.max(10, Math.ceil(chars / 60)) }, (_, n) =>
      n === 1
        ? `// anchor fact-${i}`.padEnd(59, ' ')
        : n === 6
          ? `export const fact${i} = 'FACT-${i}';`.padEnd(59, ' ')
          : `// filler line ${n + 1} of file ${i}`.padEnd(59, '.'),
    );
    out.set(`src/f${i}.ts`, lines.join('\n'));
  }
  return out;
}

function tool(name: string, stage: Tool['stage'], execute: Tool['execute'], extra: Partial<Tool> = {}): Tool {
  return {
    definition: { type: 'function', function: { name, description: name, parameters: { type: 'object', properties: {} } } },
    guidance: { whenToUse: ['sim'], whenNotToUse: ['never'], usage: ['call'] },
    stage,
    execute,
    ...extra,
  };
}

function tools(ws: Workspace, report: string): Tool[] {
  const read = tool('read_file', 'read', async (args) => {
    const body = ws.get(String(args.path));
    if (body === undefined) return `File not found: ${String(args.path)}`;
    const count = body.split('\n').length;
    return `[lines 1–${count} of ${count}]\n${body}`;
  });
  const grep = tool('grep', 'read', async (args) => {
    const pattern = new RegExp(String(args.pattern));
    const rows: string[] = [];
    for (const [path, body] of ws) {
      body.split('\n').forEach((line, n) => {
        if (pattern.test(line)) rows.push(`${path}:${n + 1}:${line.trim()}`);
      });
    }
    return rows.join('\n') || `(no matches for ${String(args.pattern)})`;
  });
  const edit = tool('edit_file', 'mutate', async (args) => {
    const path = String(args.path);
    ws.set(path, `${ws.get(path) ?? ''}\n// edited`);
    return `Patched ${path}`;
  });
  const check = tool('run_terminal', 'exec', async () => 'cwd: /w\nexit 0\nall tests passed', {
    classify: (result) => {
      const exit = /^exit (\d+)$/.exec(result.split('\n', 2)[1] ?? '');
      return exit ? { outcome: 'ok', exitCode: Number(exit[1]) } : { outcome: 'error' };
    },
  });
  const delegate = tool('delegate', 'subagent', async () => report);
  return [read, grep, edit, check, delegate, record_finding];
}

// ---------------------------------------------------------------- the model

type Behaviour = {
  /** Facts the task needs (FACT-1 … FACT-n). */
  facts: number;
  /** Independent reads/searches per turn. */
  batch: number;
  /** Start with one delegate whose report covers the first `delegated` facts. */
  delegated?: number;
  /** Repeat the first search this many extra times (a model that forgot it searched). */
  repeatSearch?: number;
  /** After gathering: edit these files, re-read them, run a passing check. */
  edit?: string[];
  /** Record each fact with record_finding when it first comes into view (with the next calls, no extra step). */
  record?: boolean;
};

const factsIn = (text: string) => [...text.matchAll(/FACT-(\d+)/g)].map((m) => Number(m[1]));

function body(message: ChatCompletionMessageParam): string {
  return typeof message.content === 'string' ? message.content : '';
}

/**
 * A model that reacts to its prompt: it learns where a fact is from a
 * search, reads the file, and before answering re-reads every fact that is
 * no longer in view (a parent re-verifying before it answers). It never
 * re-reads a fact twice at verify time, so runs end.
 */
function reactiveModel(behaviour: Behaviour): ModelCallFn {
  let calls = 0;
  const seen = new Set<number>();
  const located = new Map<number, string>();
  const verified = new Set<number>();
  const recorded = new Set<number>();
  let repeats = behaviour.repeatSearch ?? 0;
  const edits = behaviour.edit ?? [];
  let editStage = edits.length > 0 ? 0 : 3;
  let delegatePending = (behaviour.delegated ?? 0) > 0;
  return async (_model, messages) => {
    calls += 1;
    const visible = new Set<number>();
    for (const message of messages as ChatCompletionMessageParam[]) {
      // The harness card and the task record message keep recorded facts in view.
      if (message.role === 'user' && (body(message).startsWith('[Harness card') || body(message).startsWith('[Task record'))) {
        for (const fact of factsIn(body(message))) visible.add(fact);
        continue;
      }
      if (message.role !== 'tool') continue;
      const text = body(message);
      if (text.startsWith('(evicted)')) continue;
      for (const fact of factsIn(text)) visible.add(fact);
      for (const m of text.matchAll(/(src\/f\d+\.ts):\d+:.*anchor fact-(\d+)/g)) located.set(Number(m[2]), m[1]!);
    }
    for (const fact of visible) seen.add(fact);
    const prompt = Math.ceil(JSON.stringify(messages).length / 4);
    const call = (name: string, args: Record<string, unknown>): PendingToolCall => ({
      id: `c${calls}-${name}-${Math.random().toString(36).slice(2, 8)}`,
      type: 'function',
      function: { name, arguments: JSON.stringify(args) },
    });
    // New facts in view are recorded alongside whatever the turn does next.
    const records = behaviour.record
      ? [...visible]
          .filter((fact) => !recorded.has(fact) && located.has(fact))
          .map((fact) => {
            recorded.add(fact);
            return call('record_finding', { claim: `fact${fact} is FACT-${fact}`, evidence: `${located.get(fact)}:7` });
          })
      : [];
    const turn = (toolCalls: PendingToolCall[]): ModelTurn => ({
      content: '',
      toolCalls: [...records, ...toolCalls],
      finishReason: 'tool_calls',
      usage: { promptTokens: prompt, completionTokens: 30 },
    });

    if (delegatePending) {
      delegatePending = false;
      return turn([call('delegate', { profile: 'explore', objective: 'find facts', scope: 'src' })]);
    }
    if (repeats > 0) {
      repeats -= 1;
      return turn([call('grep', { pattern: 'anchor fact-1\\b' })]);
    }
    const missing = Array.from({ length: behaviour.facts }, (_, i) => i + 1).filter((fact) => !seen.has(fact));
    if (missing.length > 0) {
      const next = missing.slice(0, behaviour.batch);
      return turn(
        next.map((fact) =>
          located.has(fact)
            ? call('read_file', { path: located.get(fact) })
            : call('grep', { pattern: `anchor fact-${fact}\\b` }),
        ),
      );
    }
    if (editStage < 3) {
      editStage += 1;
      if (editStage === 1) return turn(edits.map((path) => call('edit_file', { path })));
      if (editStage === 2) return turn(edits.map((path) => call('read_file', { path })));
      return turn([call('run_terminal', { command: 'npm test' })]);
    }
    const stale = Array.from({ length: behaviour.facts }, (_, i) => i + 1).filter(
      (fact) => !visible.has(fact) && !verified.has(fact) && located.has(fact),
    );
    if (stale.length > 0) {
      const next = stale.slice(0, behaviour.batch);
      for (const fact of next) verified.add(fact);
      return turn(next.map((fact) => call('read_file', { path: located.get(fact) })));
    }
    if (records.length > 0) return turn([]);
    return { content: 'All facts found.', toolCalls: [], finishReason: 'stop', usage: { promptTokens: prompt, completionTokens: 30 } };
  };
}

// ---------------------------------------------------------------- running

type Sim = { trace: TraceEvent[]; steps: number };

/**
 * The budget the shapes run on: the shipped derivation for a 96k window.
 * The fake workspaces (80k–120k tokens of files) cross its hard cap
 * (86.4k) and its window guard, so the compactions the invariants measure
 * actually happen; on the 260k default most of these runs would never
 * need one.
 */
const SIM_BUDGET = contextBudgetForWindow(96_000);

async function simulate(
  behaviour: Behaviour,
  ws: Workspace,
  config: Partial<RunLoopConfig> = {},
  /** Earlier turns of the thread, before this run's user message. */
  prior: ChatCompletionMessageParam[] = [],
): Promise<Sim> {
  const trace: TraceEvent[] = [];
  const report = Array.from({ length: behaviour.delegated ?? 0 }, (_, i) => `- FACT-${i + 1} in src/f${i + 1}.ts:7`)
    .join('\n')
    .padEnd(6_000, ' ');
  await runLoop(reactiveModel(behaviour), [...prior, { role: 'user', content: 'collect the facts' }], createToolRegistry(tools(ws, report)), {
    model: 'sim',
    mode: 'workspace',
    runId: 'sim-run',
    limits: { maxIterations: 120, toolTimeoutMs: 5_000, maxPromptTokens: 50_000_000 },
    trace: (event) => trace.push(event),
    putBlob: async () => 'a'.repeat(64),
    contextBudget: SIM_BUDGET,
    ...config,
  });
  // The hard cap's summary call is a tools-off side call (llm_response
  // final), not a loop step.
  return { trace, steps: trace.filter((event) => event.type === 'llm_response' && !event.final).length };
}

/** An earlier turn of about `tokens` (a heavy conversation). */
function priorConversation(tokens: number): ChatCompletionMessageParam[] {
  return [
    { role: 'user', content: 'an earlier question' },
    { role: 'assistant', content: 'earlier answer. '.repeat(Math.floor((tokens * 4) / 16)) },
  ];
}

const of = <T extends TraceEvent['type']>(sim: Sim, type: T) =>
  sim.trace.filter((event): event is Extract<TraceEvent, { type: T }> => event.type === type);

/** Shapes the invariants are measured on (a small matrix of model behaviours). */
const SHAPES = {
  /** Research over many mid-size files, two reads per turn, facts recorded as found. */
  research: () => simulate({ facts: 16, batch: 2, record: true }, workspace(16, 20_000)),
  /** The same research by a model that never records: what the record saves. */
  unrecorded: () => simulate({ facts: 16, batch: 2 }, workspace(16, 20_000)),
  /** A long research run over many small files: residue builds up and is folded. */
  long: () => simulate({ facts: 120, batch: 3, record: true }, workspace(120, 4_000)),
  /** Many small files read one at a time: many short steps, few removals. */
  serial: () => simulate({ facts: 14, batch: 1 }, workspace(14, 8_000)),
  /** A delegate report first, then the parent's own reads. */
  delegated: () => simulate({ facts: 12, batch: 2, delegated: 6, record: true }, workspace(12, 20_000)),
  /** A search the model repeats. */
  repeat: () => simulate({ facts: 3, batch: 1, repeatSearch: 4 }, workspace(3, 4_000)),
  /** Gather, edit, re-read the edited file, pass a check. */
  /** A multi-file change: four large files edited and re-read, then a passing check (the milestone). */
  change: () =>
    simulate(
      { facts: 4, batch: 2, edit: ['src/f1.ts', 'src/f2.ts', 'src/f3.ts', 'src/f4.ts'] },
      workspace(4, 30_000),
    ),
  /**
   * The research run on a thread whose earlier turns are just under the
   * between-run compaction trigger: the run starts as on a fresh thread
   * (the host compacts between runs); mid-run it may still cross the hard
   * cap, which then fires as designed.
   */
  conversation: () =>
    simulate({ facts: 16, batch: 2, record: true }, workspace(16, 20_000), {}, priorConversation(0.9 * compactionMarks(SIM_BUDGET).at)),
  /** Two large files still in view, both edited and re-read: the old reads are superseded. */
  rework: () => simulate({ facts: 2, batch: 2, edit: ['src/f1.ts', 'src/f2.ts'] }, workspace(2, 30_000)),
  /** The research run with the window guard on: size-based removals fire. */
  guarded: () =>
    simulate({ facts: 16, batch: 2, record: true }, workspace(16, 20_000), {
      flags: { ...DEFAULT_HARNESS_FLAGS, windowGuard: true },
    }),
  /** The same guarded run by a model that never records: removals are `budget`, and verify-time re-reads are restores. */
  'guarded-unrecorded': () =>
    simulate({ facts: 16, batch: 2 }, workspace(16, 20_000), {
      flags: { ...DEFAULT_HARNESS_FLAGS, windowGuard: true },
    }),
  /** Reads that cross the hard cap: the forced mid-run compaction fires and the run continues. */
  capped: () => simulate({ facts: 20, batch: 2, record: true }, workspace(20, 20_000)),
};
type ShapeName = keyof typeof SHAPES;
const runs = new Map<ShapeName, Promise<Sim>>();
const run = (name: ShapeName) => {
  if (!runs.has(name)) runs.set(name, SHAPES[name]());
  return runs.get(name)!;
};

/** Reads of the same lines whose identical text had been removed: core's exact restores, counted, not re-derived. */
function exactRestores(sim: Sim): number {
  return of(sim, 'context_restored').filter((event) => event.kind === 'exact').length;
}

// ---------------------------------------------------------------- invariants

/** I1: outside a boundary, at most one removal pass per this many steps. */
const REMOVAL_EVERY_STEPS = 4;
/** I2: residue (cards + old call arguments) stays under this share of the prompt. */
const RESIDUE_MAX_SHARE = 0.25;
/** I2: residue under this many tokens is never a concern, whatever its share of a small prompt. */
const RESIDUE_FLOOR_TOKENS = 6_000;
/** I3: per step, the prompt grows by at most the new content plus this many tokens. */
const GROWTH_SLACK_TOKENS = 600;

describe('harness invariants over a reacting model', () => {
  it('the simulated runs finish and actually exercise the harness', async () => {
    for (const name of Object.keys(SHAPES) as ShapeName[]) {
      const sim = await run(name);
      expect(of(sim, 'run_finish')[0]?.status, name).toBe('completed');
      expect(of(sim, 'context_shape').length, name).toBe(sim.steps);
    }
    expect(of(await run('guarded'), 'context_evicted').length).toBeGreaterThan(0);
  });

  it('I1: removals happen at boundaries, not every step', async () => {
    for (const name of ['research', 'unrecorded', 'long', 'conversation'] as ShapeName[]) {
      const sim = await run(name);
      const removalSteps = new Set(of(sim, 'context_evicted').map((event) => event.iteration)).size;
      expect(removalSteps, name).toBeLessThanOrEqual(Math.ceil(sim.steps / REMOVAL_EVERY_STEPS));
    }
  });

  it('I1: the window guard’s pass leaves the prompt under the guard (no trimming to the send limit)', async () => {
    const guard = windowGuardTokens(SIM_BUDGET);
    const sim = await run('guarded');
    // A pass traces cited results apart from the rest ('cited', 'budget').
    const passes = of(sim, 'context_evicted').filter((event) => event.reason === 'budget' || event.reason === 'cited');
    expect(passes.length).toBeGreaterThan(0);
    for (const pass of passes) {
      // The newest steps’ results are pinned, so they may sit above the guard.
      const pinned = of(sim, 'tool_complete')
        .filter((event) => event.iteration >= pass.iteration - 1)
        .reduce((sum, event) => sum + Math.ceil((event.resultChars ?? 0) / 4), 0);
      expect(pass.afterTokens, `step ${pass.iteration}`).toBeLessThanOrEqual(guard + pinned + GROWTH_SLACK_TOKENS);
    }
  });

  it('I2: residue stays bounded (a small floor, or a quarter of the prompt)', async () => {
    // A share alone misleads when the prompt is small because findings
    // stand in for reads; the property is that residue stays bounded.
    const mark = RESIDUE_FLOOR_TOKENS;
    for (const name of ['research', 'unrecorded', 'serial', 'delegated', 'long'] as ShapeName[]) {
      for (const shape of of(await run(name), 'context_shape')) {
        expect(shape.residueTokens, `${name} step ${shape.iteration}`).toBeLessThanOrEqual(
          Math.max(mark + GROWTH_SLACK_TOKENS, shape.promptTokens * RESIDUE_MAX_SHARE),
        );
      }
    }
  });

  // The prompt is reshaped only at boundaries. Between them a call
  // keeps the previous call's whole prompt (but its ephemeral card) as its
  // prefix; a shorter stable prefix must come with a boundary decision at
  // the step before (residency runs at the end of a step).
  it('I3: the cached prefix breaks only at a traced boundary', async () => {
    let breaks = 0;
    for (const name of Object.keys(SHAPES) as ShapeName[]) {
      const sim = await run(name);
      const boundaries = new Set(
        of(sim, 'policy_decision').filter((event) => event.kind === 'boundary').map((event) => event.iteration),
      );
      const shapes = of(sim, 'context_shape');
      const unexplained: number[] = [];
      for (let i = 1; i < shapes.length; i++) {
        const prev = shapes[i - 1]!;
        const kept = prev.messages - ((prev.cardTokens ?? 0) > 0 ? 1 : 0);
        if (shapes[i]!.prefixStableMessages >= kept) continue;
        breaks += 1;
        if (!boundaries.has(prev.iteration)) unexplained.push(shapes[i]!.iteration);
      }
      expect(unexplained, name).toEqual([]);
    }
    // Not vacuous: the shapes do reshape their prompts.
    expect(breaks).toBeGreaterThan(0);
  });

  // A break made only to save tokens (superseded copies, the residue fold)
  // must pay for the cached tokens it re-bills: what it frees is at least
  // RESHAPE_PAYBACK_SHARE of them. Breaks with a required reason (a stub,
  // the task record, an ephemeral re-read, the window guard, the hard cap)
  // are not judged here. Optional removals that did not pay are traced
  // `reshape_held` instead.
  it('I3: a break made only to save tokens pays for the cache it re-bills', async () => {
    const optional = new Set(['boundary:working_set', 'boundary:residue']);
    let judged = 0;
    let held = 0;
    for (const name of Object.keys(SHAPES) as ShapeName[]) {
      const sim = await run(name);
      const decisions = of(sim, 'policy_decision');
      held += decisions.filter((event) => event.ids.some((id) => id.startsWith('reshape_held:'))).length;
      const boundaryIds = new Map<number, string[]>();
      for (const event of decisions.filter((decision) => decision.kind === 'boundary')) {
        boundaryIds.set(event.iteration, [...(boundaryIds.get(event.iteration) ?? []), ...event.ids]);
      }
      const shapes = of(sim, 'context_shape');
      for (let i = 1; i < shapes.length; i++) {
        const prev = shapes[i - 1]!;
        const cur = shapes[i]!;
        const ids = boundaryIds.get(prev.iteration);
        if (!ids || !ids.every((id) => optional.has(id)) || boundaryIds.has(cur.iteration)) continue;
        const cached = prev.promptTokens - (prev.cardTokens ?? 0);
        const rebilled = Math.max(0, cached - (cur.prefixStableTokens ?? cached));
        const added = of(sim, 'tool_complete')
          .filter((event) => event.iteration === prev.iteration)
          .reduce((sum, event) => sum + Math.ceil((event.resultChars ?? 0) / 4), 0);
        const freed = cached + added - (cur.promptTokens - (cur.cardTokens ?? 0));
        judged += 1;
        expect(freed + GROWTH_SLACK_TOKENS, `${name} step ${cur.iteration}`).toBeGreaterThanOrEqual(
          rebilled * RESHAPE_PAYBACK_SHARE,
        );
      }
    }
    // Not vacuous: the shapes reach the rule, by a kept break or a held one.
    expect(judged + held).toBeGreaterThan(0);
  });

  it('I3: a step adds no more to the prompt than its new content', async () => {
    for (const name of Object.keys(SHAPES) as ShapeName[]) {
      const sim = await run(name);
      const shapes = of(sim, 'context_shape');
      for (let i = 1; i < shapes.length; i++) {
        const before = shapes[i - 1]!;
        const after = shapes[i]!;
        const added = of(sim, 'tool_complete')
          .filter((event) => event.iteration === before.iteration)
          .reduce((sum, event) => sum + Math.ceil((event.resultChars ?? 0) / 4), 0);
        expect(after.promptTokens - before.promptTokens, `${name} step ${after.iteration}`).toBeLessThanOrEqual(
          added + GROWTH_SLACK_TOKENS,
        );
      }
    }
  });

  it('I4: a child run stays inside its allocation', async () => {
    const allocation = childAllocation({
      profile: { maxToolCalls: 450, maxIterations: 200, maxPromptTokens: 2_500_000 },
      thoroughness: 'quick',
      parentRemaining: 10_000_000,
    })!;
    // A model that never stops searching: only the limits end it.
    const sim = await simulate({ facts: 60, batch: 3 }, workspace(60, 8_000), {
      limits: {
        maxIterations: allocation.maxIterations,
        maxToolCalls: allocation.maxToolCalls,
        maxPromptTokens: allocation.maxPromptTokens,
        toolTimeoutMs: 5_000,
      },
    });
    const finish = of(sim, 'run_finish')[0]!;
    const lastCall = of(sim, 'llm_response').at(-1)?.usage?.promptTokens ?? 0;
    expect(finish.toolCalls).toBeLessThanOrEqual(allocation.maxToolCalls);
    // The budget is checked before a call, so one call can cross it.
    expect(finish.usage?.own.promptTokens ?? 0).toBeLessThanOrEqual(allocation.maxPromptTokens + lastCall);
  });

  it('I5: a sub-agent report is never removed to save tokens', async () => {
    const sim = await run('delegated');
    const reportIds = new Set(of(sim, 'tool_start').filter((event) => event.toolName === 'delegate').map((event) => event.toolCallId));
    const removed = of(sim, 'context_evicted').flatMap((event) => event.toolCallIds ?? []);
    expect(removed.filter((id) => reportIds.has(id))).toEqual([]);
  });

  it('I6: an unchanged range is never charged a fresh model step when findings are recorded', async () => {
    for (const name of ['research', 'delegated', 'long'] as ShapeName[]) {
      expect(exactRestores(await run(name)), name).toBe(0);
    }
  });

  it('the record is what removes re-reads: the same task without it re-reads, and costs more', async () => {
    // Size-based removals only exist under the window guard now, so the
    // comparison runs guarded: what differs between the two runs is the
    // record, not the evictions.
    const recorded = await run('guarded');
    const unrecorded = await run('guarded-unrecorded');
    expect(exactRestores(unrecorded)).toBeGreaterThan(0);
    const spent = (sim: Sim) => of(sim, 'run_finish')[0]?.usage?.own.promptTokens ?? 0;
    expect(spent(recorded)).toBeLessThan(spent(unrecorded));
  });

  it('I6 holds where nothing was removed (the measure itself is sound)', async () => {
    const sim = await simulate({ facts: 3, batch: 3 }, workspace(3, 2_000));
    expect(of(sim, 'context_evicted')).toHaveLength(0);
    expect(exactRestores(sim)).toBe(0);
  });

  /**
   * Mechanisms that must each fire on at least one shape.
   * `context_evicted:cited` is not listed: a cited file view leaves only in
   * the window guard’s pass, after searches; residency.test.ts covers it.
   */
  const REACHABLE = [
    'context_evicted:budget',
    'context_evicted:superseded',
    'context_evicted:ephemeral',
    'context_compacted_inrun:hard_cap',
    'policy_decision:guard',
    'policy_decision:card',
    // Each decision id, not only its kind.
    'decision:dedupe_answered',
    'decision:repeat_answered',
    'decision:reread_budget',
    'decision:advice',
    'decision:open',
    // `context_compacted_inrun:residue` is not listed: the re-read budget
    // bounds the refill that used to push a sim past the window guard, so no
    // shape here builds the card backlog the free fold recaps. The fold is
    // pinned directly (context/residency.test.ts, foldResidue) and is the
    // hard-cap fallback, which the `capped` shapes cover.
  ];

  it('I7: every mechanism fires on at least one shape', async () => {
    const fired = new Set<string>();
    for (const name of Object.keys(SHAPES) as ShapeName[]) {
      for (const event of (await run(name)).trace) {
        if (event.type === 'context_evicted') fired.add(`context_evicted:${event.reason ?? 'none'}`);
        if (event.type === 'context_compacted_inrun') fired.add(`context_compacted_inrun:${event.reason ?? 'size'}`);
        if (event.type === 'policy_decision') {
          fired.add(`policy_decision:${event.kind}`);
          for (const id of event.ids) fired.add(`decision:${id.split(':')[0]}`);
        }
      }
    }
    expect(REACHABLE.filter((mechanism) => !fired.has(mechanism))).toEqual([]);
  });

  // A conversation under the between-run trigger never needs the hard cap on
  // its first steps. A run whose own reads cross the hard cap must compact
  // mid-run and continue; one that starts over the cap with nothing
  // removable (its own steps are all new) stops resumably as
  // `limit.context` instead of looping or crashing — the host compacts the
  // thread after it, so the next run starts smaller.
  it('the hard cap fires mid-run and the run continues to completion', async () => {
    const sim = await run('capped');
    expect(of(sim, 'run_finish')[0]?.status).toBe('completed');
    const caps = of(sim, 'context_compacted_inrun').filter((event) => event.reason === 'hard_cap');
    expect(caps.length).toBeGreaterThan(0);
    // Each compaction lands under the cap it fired at.
    for (const cap of caps) {
      expect(cap.afterTokens).toBeLessThanOrEqual(hardCapTokens(SIM_BUDGET));
    }
  });

  it('a run that starts over the hard cap stops resumably instead of looping', async () => {
    const over = await simulate(
      { facts: 16, batch: 2, record: true },
      workspace(16, 20_000),
      {},
      priorConversation(1.05 * hardCapTokens(SIM_BUDGET)),
    );
    expect(of(over, 'run_finish')[0]?.status).toBe('incomplete');
    const reason = of(over, 'limit')
      .map((event) => event.reason)
      .find((text) => text.startsWith('limit.context:'));
    expect(reason).toBeDefined();
    expect(isResumableStop(reason ?? '')).toBe(true);
  });

  it('uses a real context budget (the shipped derivation for its window)', () => {
    expect(SIM_BUDGET).toEqual(contextBudgetForWindow(SIM_BUDGET.windowTokens));
    // The between-run trigger sits under the mid-run hard cap.
    expect(compactionMarks(SIM_BUDGET).at).toBeLessThan(hardCapTokens(SIM_BUDGET));
  });
});
