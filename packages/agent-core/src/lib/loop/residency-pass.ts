/** Shrink the live prompt after tool turns and at hard-cap boundaries. */
import {
  CARD_MARKS,
  CHARS_PER_TOKEN,
  hardCapTokens,
  inputBudgetTokens,
  restoreFilesTokens,
  windowGuardTokens,
  type ToolOutcome,
} from '@agent/agent-models';

import { stubLiveToolResults } from '../context/assemble-context';
import { toolCallIndex } from '../context/outcome-card';
import {
  applyEvictions,
  foldRunRange,
  manageWorkingSet,
  MIN_EVICT_CHARS,
  planFreeWorkingSet,
  planResidueFold,
  replaceRunWithRecap,
  runCut,
  windowCard,
  windowDeferrable,
  type EvictionReason,
  type EvictionResult,
  renderRecap,
  type InRunCompactionResult,
  type Recap,
  type WorkingSetView,
} from '../context/residency';
import { firstChangedIndex, type ReshapeCost } from '../context/reshape-cost';
import { readRestoredFiles } from '../context/restore-files';
import {
  acceptRunSummary,
  buildRunSummaryMessages,
  changedFilesFrom,
} from '../context/sectioned-summary';
import { estimatePromptTokens } from '../model/estimate-prompt-tokens';
import {
  callModelWithRetry,
  errorText,
  isTransientModelError,
} from './model-retry';
import type { ToolRegistry } from '../tools/types';
import { sha256Text } from '../tools/web/source';
import { toolCallKey } from './call-identity';
import { tracePolicyDecision } from './policy-trace';
import {
  isRecordMessage,
  recordDeltaTokens,
  recordMessage,
  removeRecordMessages,
} from './record-message';
import type { RunState } from './run-state';
import { recordOverflowText } from './state-card';

export type ResidencyView = Pick<
  RunState,
  | 'messages'
  | 'runStart'
  | 'iterations'
  | 'contextBudget'
  | 'flags'
  | 'traitsOf'
  | 'task'
  | 'runId'
  | 'trace'
  | 'readDedupe'
  | 'ephemeralCalls'
  | 'skillLoads'
  | 'recordedThrough'
  | 'recordBlobSha'
  | 'recordBlobKey'
  | 'cachedThrough'
  | 'recap'
  | 'reshapeShare'
> & {
  readonly tools: Pick<RunState['tools'], 'definitions'>;
  readonly webSources: Pick<RunState['webSources'], 'putBlob'>;
  readonly admission: Pick<
    RunState['admission'],
    'forgetSkillLoads' | 'forgetDeferredCall'
  >;
};

/**
 * The prompt projection after a tool turn. The prompt's prefix is cached
 * by the provider, so a reshape is a cost, not only a saving: a rewrite at
 * message i re-bills everything after i once (`context/reshape-cost`).
 *
 * Order: cap oversized recent results (a stub is required, not optional);
 * note where this step already breaks the prefix (that stub, or the record
 * message about to be replaced); ephemeral re-reads leave (required: the
 * re-read budget decided it); then the two optional reshapes, each kept
 * only when it pays for the cached tokens it newly breaks — superseded
 * copies, judged cut by cut, then card-only steps folding into the recap.
 * A held reshape is traced (`reshape_held`) and weighed again at the next
 * step. Last, when the card's new findings pass
 * `CARD_MARKS.recordDeltaTokens`, the task record is written into the
 * history as one message, cached until the next one. Everything else only
 * grows until the hard cap forces one compaction (`enforceHardCap`, which
 * the loop calls at the same boundary).
 */
export async function manageResidency(s: ResidencyView): Promise<void> {
  const triggers: string[] = [];
  const unstubbed = s.messages.slice();
  const stubbed = stubLiveToolResults(
    s.messages,
    s.contextBudget,
    s.runStart,
    s.flags,
    (id) => s.readDedupe.forget([id]),
  );
  if (stubbed > 0) triggers.push('stub');

  const putBlob = (text: string) => s.webSources.putBlob(text);

  await storeRecordOverflow(s, putBlob);
  const stepOf = (toolCallId: string) => s.task.callIteration(toolCallId);

  const findings = s.flags.stateCard ? s.task.snapshot().evidence.findings : [];
  const recordDue =
    findings.length > s.recordedThrough &&
    recordDeltaTokens(findings, s.recordedThrough) >=
      CARD_MARKS.recordDeltaTokens;

  let rideFrom = firstChangedIndex(unstubbed, s.messages) ?? s.messages.length;
  if (recordDue)
    rideFrom = Math.min(
      rideFrom,
      firstRecordIndex(s.messages, s.runStart) ?? s.messages.length,
    );

  const evictions = await freeEvictions(s, putBlob, rideFrom);
  rideFrom = evictions.rideFrom;
  if (evictions.reasons.includes('ephemeral')) triggers.push('ephemeral');
  if (evictions.reasons.includes('superseded')) triggers.push('working_set');

  const residue = await planResidueFold(
    s.messages,
    s.runStart,
    s.contextBudget,
    s.tools.definitions,
    s.recap,
    {
      keepFindingCalls: !s.flags.stateCard,
      stepOf,
      putBlob,
      traitsOf: s.traitsOf,
      rideFrom,
      cachedThrough: s.cachedThrough,
      share: s.reshapeShare,
    },
  );
  if (residue?.kind === 'apply') {
    s.messages.splice(0, s.messages.length, ...residue.after);
    s.recap = residue.folded.recap;
    traceFold(s, residue.folded, 'residue');
    triggers.push('residue');
  } else if (residue?.kind === 'hold') {
    traceHeld(s, 'residue', residue.cost);
  }

  if (recordDue) {
    removeRecordMessages(s.messages, s.runStart);
    if (findings.length > 0) {
      s.messages.push(
        recordMessage(
          findings,
          s.contextBudget.recordCardTokens,
          s.recordBlobSha,
        ),
      );
      s.recordedThrough = findings.length;
    }
    triggers.push('record');
  }
  if (triggers.length > 0) {
    tracePolicyDecision(
      s,
      'boundary',
      triggers.map((trigger) => `boundary:${trigger}`),
      'prompt reshaped at this step',
      {
        findingsInHistory: s.recordedThrough,
      },
    );
  }
}

type GuardedRow = {
  index: number;
  toolCallId: string;
  name: string;
  rawArgs: string;
  content: string;
};

async function deferRow(s: ResidencyView, row: GuardedRow): Promise<void> {
  const traits = s.traitsOf(row.name);
  const sha = await s.webSources.putBlob(row.content);
  const card = windowCard(row.name, row.rawArgs, traits, row.content, sha);
  s.messages[row.index] = {
    role: 'tool',
    tool_call_id: row.toolCallId,
    content: card,
  };
  s.readDedupe.forget([row.toolCallId]);
  let args: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(row.rawArgs);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed))
      args = parsed as Record<string, unknown>;
  } catch {
    /* empty */
  }
  s.admission.forgetDeferredCall(row.name, args);
  const key = toolCallKey(row.name, args);
  const calls = toolCallIndex(s.messages);
  for (let i = s.runStart; i < s.messages.length; i++) {
    const message = s.messages[i];
    if (
      i === row.index ||
      message?.role !== 'tool' ||
      typeof message.content !== 'string'
    )
      continue;
    if (!message.content.startsWith('(unchanged')) continue;
    const info = calls.get(message.tool_call_id);
    if (!info || info.name !== row.name) continue;
    let otherArgs: unknown = {};
    try {
      otherArgs = JSON.parse(info.args);
    } catch {
      continue;
    }
    if (toolCallKey(info.name, otherArgs) !== key) continue;
    s.messages[i] = {
      role: 'tool',
      tool_call_id: message.tool_call_id,
      content: card,
    };
  }
  s.trace({
    type: 'tool_note',
    runId: s.runId,
    iteration: s.iterations,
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
  s: ResidencyView,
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
  if (estimatePromptTokens(s.messages, s.tools.definitions) <= guard) return;
  const putBlob = (text: string) => s.webSources.putBlob(text);
  if (
    await workingSetPass(s, putBlob, {
      marks: { high: guard, low: guard },
      keepSteps: 1,
    })
  ) {
    tracePolicyDecision(
      s,
      'boundary',
      ['boundary:window', 'boundary:working_set'],
      'turn past the window guard: earlier results left first',
    );
  }
  if (estimatePromptTokens(s.messages, s.tools.definitions) <= guard) return;
  let index = -1;
  for (let i = s.messages.length - 1; i >= s.runStart; i--) {
    const message = s.messages[i];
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
export async function enforceWindow(s: ResidencyView): Promise<number> {
  const input = inputBudgetTokens(s.contextBudget);
  const sendLimit =
    input - s.contextBudget.recordCardTokens - CARD_LINES_TOKENS;
  const estimate = () => estimatePromptTokens(s.messages, s.tools.definitions);
  const before = estimate();
  if (before <= sendLimit) return before;
  const putBlob = (text: string) => s.webSources.putBlob(text);
  const guard = windowGuardTokens(s.contextBudget);
  const marks = { high: guard, low: guard };
  const triggers = ['boundary:window'];
  if (await workingSetPass(s, putBlob, { marks, keepSteps: 2 }))
    triggers.push('boundary:working_set');
  if (estimate() > sendLimit) {
    const lastStep = s.iterations - 1;
    const calls = toolCallIndex(s.messages);
    const rows: GuardedRow[] = [];
    for (let i = s.runStart; i < s.messages.length; i++) {
      const message = s.messages[i];
      if (message?.role !== 'tool' || typeof message.content !== 'string')
        continue;
      if (s.task.callIteration(message.tool_call_id) !== lastStep) continue;
      const info = calls.get(message.tool_call_id);
      if (
        !info ||
        message.content.length < MIN_EVICT_CHARS ||
        message.content.startsWith('(')
      )
        continue;
      if (!windowDeferrable(s.traitsOf(info.name))) continue;
      rows.push({
        index: i,
        toolCallId: message.tool_call_id,
        name: info.name,
        rawArgs: info.args,
        content: message.content,
      });
    }
    rows.sort((a, b) => b.content.length - a.content.length);
    for (const row of rows) {
      if (estimate() <= sendLimit) break;
      await deferRow(s, row);
      if (!triggers.includes('boundary:deferred'))
        triggers.push('boundary:deferred');
    }
  }
  const after = estimate();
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

function firstRecordIndex(
  messages: ResidencyView['messages'],
  runStart: number,
): number | null {
  for (let i = runStart; i < messages.length; i++) {
    if (isRecordMessage(messages[i])) return i;
  }
  return null;
}

function traceHeld(
  s: ResidencyView,
  what: 'working_set' | 'residue',
  cost: ReshapeCost,
): void {
  tracePolicyDecision(
    s,
    'guard',
    [`reshape_held:${what}`],
    'would re-bill more cached tokens than it frees',
    {
      freedTokens: Math.round(cost.freedTokens),
      brokenTokens: Math.round(cost.brokenTokens),
      share: Math.round(s.reshapeShare * 100) / 100,
    },
  );
}

async function workingSetPass(
  s: ResidencyView,
  putBlob: (text: string) => Promise<string>,
  options: { marks: { high: number; low: number }; keepSteps?: number },
): Promise<boolean> {
  const { keepSteps, marks } = options;
  const evicted = await manageWorkingSet(
    s.messages,
    s.runStart,
    keepSteps === undefined
      ? s.contextBudget
      : { ...s.contextBudget, inRunKeepToolResults: keepSteps },
    s.tools.definitions,
    putBlob,
    s.traitsOf,
    workingSetView(s),
    { marks },
  );
  if (!evicted) return false;
  commitEvictions(s, evicted);
  return true;
}

function workingSetView(s: ResidencyView): WorkingSetView {
  return {
    iteration: s.iterations,
    callIteration: (id) => s.task.callIteration(id),
    lastTouch: (path) => s.task.lastTouch(path),
    isUnchecked: (path) => s.task.isUnchecked(path),
    isCited: (path) => s.task.isCited(path),
    isRestored: (path) => s.task.wasRestored(path),
    isEphemeralCall: (id) => s.ephemeralCalls.has(id),
  };
}

async function freeEvictions(
  s: ResidencyView,
  putBlob: (text: string) => Promise<string>,
  rideFrom: number,
): Promise<{ rideFrom: number; reasons: EvictionReason[] }> {
  const plan = planFreeWorkingSet(
    s.messages,
    s.runStart,
    s.contextBudget,
    s.tools.definitions,
    s.traitsOf,
    workingSetView(s),
    rideFrom,
    s.cachedThrough,
    s.reshapeShare,
  );
  if (!plan) return { rideFrom, reasons: [] };
  if (plan.held) traceHeld(s, 'working_set', plan.cost);
  if (plan.apply.length === 0) return { rideFrom, reasons: [] };
  const before = s.messages.slice();
  const evicted = await applyEvictions(
    s.messages,
    plan.apply,
    putBlob,
    s.tools.definitions,
    plan.beforeTokens,
  );
  if (!evicted) return { rideFrom, reasons: [] };
  commitEvictions(s, evicted);
  return {
    rideFrom: Math.min(
      rideFrom,
      firstChangedIndex(before, s.messages) ?? rideFrom,
    ),
    reasons: Object.keys(evicted.byReason) as EvictionReason[],
  };
}

function commitEvictions(s: ResidencyView, evicted: EvictionResult): void {
  s.readDedupe.forget(evicted.toolCallIds);
  for (const id of evicted.toolCallIds) s.ephemeralCalls.delete(id);
  for (const [reason, ids] of Object.entries(evicted.byReason) as Array<
    [EvictionReason, string[]]
  >) {
    s.trace({
      type: 'context_evicted',
      runId: s.runId,
      iteration: s.iterations,
      evicted: ids.length,
      beforeTokens: evicted.beforeTokens,
      afterTokens: evicted.afterTokens,
      toolCallIds: ids,
      reason,
    });
  }
}

function setRecap(
  s: Pick<RunState, 'messages' | 'runStart' | 'recap'>,
  recap: Recap,
): void {
  s.recap = recap;
  s.messages[s.runStart] = renderRecap(recap);
}

async function storeRecordOverflow(
  s: ResidencyView,
  putBlob: (text: string) => Promise<string>,
): Promise<void> {
  if (!s.flags.stateCard) return;
  const full = recordOverflowText(
    s.task.snapshot().evidence.findings,
    s.contextBudget.recordCardTokens,
  );
  if (full === null) return;
  const key = sha256Text(full);
  if (key === s.recordBlobKey) return;
  s.recordBlobSha = await putBlob(full);
  s.recordBlobKey = key;
}

function traceFold(
  s: ResidencyView,
  fold: InRunCompactionResult,
  reason: 'residue' | 'hard_cap',
): void {
  s.readDedupe.forget(fold.toolCallIds);
  const foldedSkills: string[] = [];
  for (const id of fold.toolCallIds) {
    const load = s.skillLoads.get(id);
    if (load && !foldedSkills.includes(load.name)) foldedSkills.push(load.name);
    s.skillLoads.delete(id);
  }
  if (foldedSkills.length > 0) {
    s.admission.forgetSkillLoads();
    const skills = [
      ...fold.recap.skills,
      ...foldedSkills.filter((name) => !fold.recap.skills.includes(name)),
    ];
    setRecap(s, { ...fold.recap, skills });
  }
  s.trace({
    type: 'context_compacted_inrun',
    runId: s.runId,
    iteration: s.iterations,
    beforeTokens: fold.beforeTokens,
    afterTokens: fold.afterTokens,
    toolCallIds: fold.toolCallIds,
    reason,
  });
}

/**
 * The mid-run hard cap (`hardCapTokens`, 90% of the window, at most the
 * input budget), checked by the loop at every turn boundary. Past it, one
 * forced compaction: a tools-off model call summarizes this run's
 * removable steps (the sectioned summary, the prior recap folded in), with
 * the extractive recap as the fallback when the call fails or its reply is
 * not in shape. The run then continues with the same id. The kept steps
 * can alone exceed the cap, so a prompt still over it cuts deeper once,
 * keeping only the last step. Under the cap, the files the folded steps
 * edited join the recap as its files (`restoreFilesAfterCut`). Still over afterwards — or nothing
 * removable, because earlier turns fill the window — it returns why, and
 * the loop stops the run as `limit.context` (resumable) instead of looping;
 * the host compacts the thread after the run, so the next run starts
 * smaller. Core never rewrites the prefix before `runStart`. Returns null
 * when the prompt is under the cap.
 */
export async function enforceHardCap(s: RunState): Promise<string | null> {
  const cap = hardCapTokens(s.contextBudget);
  const estimate = () => estimatePromptTokens(s.messages, s.tools.definitions);
  if (estimate() <= cap) return null;
  const keeps =
    s.contextBudget.inRunKeepToolResults > 1
      ? [s.contextBudget.inRunKeepToolResults, 1]
      : [1];
  const edited: string[] = s.recap?.files.map((file) => file.path) ?? [];
  let compacted = false;
  for (const keep of keeps) {
    const prior: Recap | null = s.recap ? { ...s.recap, files: [] } : null;
    const cut = runCut(
      s.messages,
      s.runStart,
      { ...s.contextBudget, inRunKeepToolResults: keep },
      prior,
    );
    if (!cut) continue;
    const before = estimate();
    edited.push(
      ...changedFilesFrom(
        s.messages.slice(0, cut.cutEnd),
        cut.start,
        s.traitsOf,
        outcomeOf(s),
      ),
    );
    const summary = await summarizeRunSteps(s, cut, prior);
    const write = summary
      ? replaceRunWithRecap(
          s.messages,
          s.runStart,
          cut.start,
          cut.cutEnd,
          summary,
          prior,
        )
      : await foldRunRange(
          s.messages,
          s.runStart,
          cut.start,
          cut.cutEnd,
          prior,
          (text: string) => s.webSources.putBlob(text),
          (toolCallId: string) => s.task.callIteration(toolCallId),
          s.traitsOf,
        );
    s.recap = write.recap;
    compacted = true;
    const after = estimate();
    traceFold(
      s,
      { beforeTokens: before, afterTokens: after, ...write },
      'hard_cap',
    );
    tracePolicyDecision(
      s,
      'boundary',
      ['boundary:hard_cap'],
      'forced mid-run compaction at the hard cap',
      {
        beforeTokens: before,
        afterTokens: after,
        cap: Math.round(cap),
      },
    );
    if (after <= cap) {
      await restoreFilesAfterCut(s, newestLast(edited), cap - after);
      return null;
    }
  }
  return compacted
    ? `context still over the hard cap after mid-run compaction (${estimate()} of ${Math.round(cap)} tokens); the thread compacts before the next run`
    : `context over the hard cap (${estimate()} of ${Math.round(cap)} tokens) and this run has no removable steps: earlier turns fill the window; the thread compacts before the next run`;
}

function outcomeOf(
  s: RunState,
): (toolCallId: string) => ToolOutcome | undefined {
  return (toolCallId) => s.record.outcomeOf(toolCallId);
}

function newestLast(paths: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (let i = paths.length - 1; i >= 0; i--) {
    const path = paths[i];
    if (path === undefined || seen.has(path)) continue;
    seen.add(path);
    out.unshift(path);
  }
  return out;
}

async function restoreFilesAfterCut(
  s: RunState,
  edited: readonly string[],
  room: number,
): Promise<void> {
  const budget = Math.min(restoreFilesTokens(s.contextBudget), room / 2);
  const files = await readRestoredFiles(s.config.workspaceRoot, edited, budget);
  if (files.length === 0 || !s.recap) return;
  setRecap(s, { ...s.recap, files });
  tracePolicyDecision(
    s,
    'boundary',
    ['boundary:restore_files'],
    'files the folded steps edited, put back after the hard cap',
    {
      files: files.length,
      tokens: Math.round(
        files.reduce((sum, file) => sum + file.content.length, 0) /
          CHARS_PER_TOKEN,
      ),
    },
  );
}

async function summarizeRunSteps(
  s: RunState,
  cut: { start: number; cutEnd: number },
  prior: Recap | null,
): Promise<string | null> {
  const noTools: ToolRegistry = { definitions: [], byName: new Map() };
  const folded = s.messages.slice(0, cut.cutEnd);
  const messages = buildRunSummaryMessages({
    messages: s.messages,
    start: cut.start,
    end: cut.cutEnd,
    ...(prior?.body ? { previousSummary: prior.body } : {}),
    traitsOf: s.traitsOf,
  });
  const estimatedPrompt = estimatePromptTokens(messages);
  s.trace({
    type: 'llm_request',
    runId: s.runId,
    iteration: s.iterations,
    estimatedPromptTokens: estimatedPrompt,
    final: true,
  });
  try {
    const startedAt = Date.now();
    const turn = await callModelWithRetry(
      () => s.modelCall(s.config.model, messages, noTools, undefined, s.signal),
      {
        ...(s.signal ? { signal: s.signal } : {}),
        retryable: (error) =>
          !s.config.capacity?.limitReasonFor(error) &&
          isTransientModelError(error),
        onRetry: (error) => {
          tracePolicyDecision(
            s,
            'guard',
            ['model_retry'],
            `hard-cap summary call failed, retried once: ${errorText(error)}`,
          );
        },
      },
    );
    const usageEstimated = s.budget.chargeOwn(
      turn.usage,
      estimatedPrompt,
      turn.content,
    );
    s.trace({
      type: 'llm_response',
      runId: s.runId,
      iteration: s.iterations,
      finishReason: turn.finishReason,
      hasToolCalls: false,
      durationMs: Date.now() - startedAt,
      ...(turn.usage ? { usage: turn.usage } : {}),
      ...(usageEstimated ? { usageEstimated } : {}),
      final: true,
    });
    return acceptRunSummary(
      turn.content ?? '',
      changedFilesFrom(folded, cut.start, s.traitsOf, outcomeOf(s)),
    );
  } catch (error) {
    if (s.signal?.aborted) throw error;
    return null;
  }
}
