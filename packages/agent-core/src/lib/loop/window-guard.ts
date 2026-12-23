/** Keeps the prompt inside the model's window: per result as it joins, and before each model call. */
import { inputBudgetTokens, windowGuardTokens } from '@agent/agent-models';

import {
  MIN_EVICT_CHARS,
  UNCHANGED_PREFIX,
  windowCard,
  windowDeferrable,
} from '../context/cards';
import { toolCallIndex } from '../context/outcome-card';
import { manageWorkingSet } from '../context/working-set';
import { toolCallKey } from '../tools/call-identity';
import { parseToolArgs } from '../tools/traits';
import {
  commitEvictions,
  promptTokens,
  runPrompt,
  workingSetView,
} from './reshape';
import type { RunState } from './run-state';
import { tracePolicyDecision, traceStep } from './trace-step';

type GuardedRow = {
  index: number;
  toolCallId: string;
  name: string;
  rawArgs: string;
  content: string;
};

/** The result (and every pointer to it) becomes a window card; its text is stored. */
async function deferRow(s: RunState, row: GuardedRow): Promise<void> {
  const traits = s.traitsOf(row.name);
  const sha = await s.webSources.putBlob(row.content);
  const card = windowCard(row.name, row.rawArgs, traits, row.content, sha);
  s.prompt.replaceAt(row.index, {
    role: 'tool',
    tool_call_id: row.toolCallId,
    content: card,
  });
  s.readDedupe.forget([row.toolCallId]);
  const args = parseToolArgs(row.rawArgs);
  s.admission.forgetDeferredCall(row.name, args);
  const key = toolCallKey(row.name, args);
  const list = s.prompt.list;
  const calls = toolCallIndex(list);
  for (let i = s.prompt.runStart; i < list.length; i++) {
    const message = list[i];
    if (
      i === row.index ||
      message?.role !== 'tool' ||
      typeof message.content !== 'string'
    )
      continue;
    if (!message.content.startsWith(UNCHANGED_PREFIX)) continue;
    const info = calls.get(message.tool_call_id);
    if (!info || info.name !== row.name) continue;
    if (toolCallKey(info.name, parseToolArgs(info.args)) !== key) continue;
    s.prompt.replaceAt(i, {
      role: 'tool',
      tool_call_id: message.tool_call_id,
      content: card,
    });
  }
  traceStep(s, {
    type: 'tool_note',
    toolName: row.name,
    note: 'window_deferred',
    count: row.content.length,
  });
}

/**
 * flags.windowGuard, per result, right after it joined the prompt. Below
 * the window guard (`windowGuardTokens`, 0.9 of the input budget) nothing
 * happens. Past it, first make room the normal way: one working-set pass
 * down to the guard with only this turn's results pinned (results
 * the model already saw in earlier steps leave by value, cheapest first;
 * the ordinary pass pins the newest four steps, so a turn that read a lot
 * left nothing to remove and a re-read was deferred again). Only if the
 * prompt is still past the guard does this result become a window card.
 * Results of one turn settle in order, so the first stay whole. The ledger
 * and the trace keep the full result either way.
 */
export async function guardResultWindow(
  s: RunState,
  result: {
    toolCallId: string;
    name: string;
    rawArgs: string;
    content: string;
  },
): Promise<void> {
  if (
    result.content.length < MIN_EVICT_CHARS ||
    !windowDeferrable(s.traitsOf(result.name))
  )
    return;
  const guard = windowGuardTokens(s.contextBudget);
  if (promptTokens(s) <= guard) return;
  if (await makeRoom(s, guard, 1)) {
    tracePolicyDecision(
      s,
      'boundary',
      ['boundary:window', 'boundary:working_set'],
      'turn past the window guard: earlier results left first',
    );
  }
  if (promptTokens(s) <= guard) return;
  const list = s.prompt.list;
  let index = -1;
  for (let i = list.length - 1; i >= s.prompt.runStart; i--) {
    const message = list[i];
    if (
      message?.role === 'tool' &&
      message.tool_call_id === result.toolCallId
    ) {
      index = i;
      break;
    }
  }
  if (index < 0) return;
  await deferRow(s, { index, ...result });
}

const CARD_LINES_TOKENS = 1_000;

/**
 * flags.windowGuard, before a model call: the prompt plus the card it is
 * about to get would be over the input budget (window minus output
 * reserve), so the provider would reject it. In order, each only if still
 * over:
 * 1. a working-set pass down to the window guard, pinning the last
 *    completed step (the loop has already counted the call about to be
 *    sent, so pinning one step would pin nothing, and the model has not
 *    seen that step's results yet);
 * 2. the largest results of that step become window cards, as the
 *    per-result guard would have done.
 * Results before `runStart` (earlier turns) stay: only between-run
 * compaction may change them, so a thread whose earlier turns alone fill
 * the window is sent as it is (traced `stillOver`). Returns the estimate
 * after the pass.
 */
export async function enforceWindow(s: RunState): Promise<number> {
  const input = inputBudgetTokens(s.contextBudget);
  const sendLimit =
    input - s.contextBudget.recordCardTokens - CARD_LINES_TOKENS;
  const before = promptTokens(s);
  if (before <= sendLimit) return before;
  const triggers = ['boundary:window'];
  if (await makeRoom(s, windowGuardTokens(s.contextBudget), 2))
    triggers.push('boundary:working_set');
  if (promptTokens(s) > sendLimit) {
    for (const row of deferrableRows(s, s.iterations - 1)) {
      if (promptTokens(s) <= sendLimit) break;
      await deferRow(s, row);
      if (!triggers.includes('boundary:deferred'))
        triggers.push('boundary:deferred');
    }
  }
  const after = promptTokens(s);
  tracePolicyDecision(
    s,
    'boundary',
    triggers,
    'prompt over the input budget before a model call',
    {
      beforeTokens: before,
      afterTokens: after,
      sendLimit,
      stillOver: after > sendLimit,
    },
  );
  return after;
}

/** The results of one step that may become window cards, largest first. */
function deferrableRows(s: RunState, step: number): GuardedRow[] {
  const list = s.prompt.list;
  const calls = toolCallIndex(list);
  const rows: GuardedRow[] = [];
  for (let i = s.prompt.runStart; i < list.length; i++) {
    const message = list[i];
    if (message?.role !== 'tool' || typeof message.content !== 'string')
      continue;
    if (s.task.callIteration(message.tool_call_id) !== step) continue;
    const info = calls.get(message.tool_call_id);
    if (
      !info ||
      message.content.length < MIN_EVICT_CHARS ||
      message.content.startsWith('(') ||
      !windowDeferrable(s.traitsOf(info.name))
    )
      continue;
    rows.push({
      index: i,
      toolCallId: message.tool_call_id,
      name: info.name,
      rawArgs: info.args,
      content: message.content,
    });
  }
  return rows.sort((a, b) => b.content.length - a.content.length);
}

/** One working-set pass down to `guard`, leaving the newest `keepSteps` steps alone. True when something left. */
async function makeRoom(
  s: RunState,
  guard: number,
  keepSteps: number,
): Promise<boolean> {
  const evicted = await manageWorkingSet(
    runPrompt(s, keepSteps),
    workingSetView(s),
    (text) => s.webSources.putBlob(text),
    { marks: { high: guard, low: guard } },
  );
  if (!evicted) return false;
  commitEvictions(s, evicted);
  return true;
}
