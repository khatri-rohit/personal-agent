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
  foldResidue,
  foldRunRange,
  manageWorkingSet,
  MIN_EVICT_CHARS,
  planWorkingSet,
  replaceRunWithRecap,
  runCut,
  windowCard,
  type EvictionReason,
  type EvictionResult,
  renderRecap,
  type InRunCompactionResult,
  type Recap,
  type WorkingSetView,
} from '../context/residency';
import { chooseRemovals, firstChangedIndex, reshapeCost, type ReshapeCost } from '../context/reshape-cost';
import { readRestoredFiles } from '../context/restore-files';
import { acceptRunSummary, buildRunSummaryMessages, changedFilesFrom } from '../context/sectioned-summary';
import { estimatePromptTokens } from '../model/estimate-prompt-tokens';
import { callModelWithRetry, errorText, isTransientModelError } from './model-retry';
import type { ToolTraits } from '../tools/traits';
import type { ToolRegistry } from '../tools/types';
import { sha256Text } from '../tools/web/source';
import { toolCallKey } from './call-identity';
import { tracePolicyDecision } from './policy-trace';
import { isRecordMessage, recordDeltaTokens, recordMessage, removeRecordMessages } from './record-message';
import type { RunState } from './run-state';
import { recordOverflowText } from './state-card';

/**
 * What the pass reads from the run, and the fields it writes: the prompt
 * (`messages`, its job), the residency counters `recordedThrough`,
 * `recordBlobSha` and `recordBlobKey`, and the removed calls it tells read
 * dedupe, skill loads and admission about.
 */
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
  readonly admission: Pick<RunState['admission'], 'forgetSkillLoads' | 'forgetDeferredCall'>;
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
  // A result cut here is no longer in the prompt in full: read dedupe must
  // not answer an identical call with "identical to the earlier result above".
  const stubbed = stubLiveToolResults(s.messages, s.contextBudget, s.runStart, s.flags, (id) =>
    s.readDedupe.forget([id]),
  );
  if (stubbed > 0) triggers.push('stub');

  const putBlob = (text: string) => s.webSources.putBlob(text);

  await storeRecordOverflow(s, putBlob);
  // Recap lines carry the step each folded call ran in.
  const stepOf = (toolCallId: string) => s.task.callIteration(toolCallId);

  // The task record joins the history when it outgrows the card's budget;
  // the card then carries only findings recorded after it.
  const findings = s.flags.stateCard ? s.task.snapshot().evidence.findings : [];
  const recordDue =
    findings.length > s.recordedThrough &&
    recordDeltaTokens(findings, s.recordedThrough) >= CARD_MARKS.recordDeltaTokens;

  // Where this step already breaks the cached prefix. Tokens after it are
  // re-billed whatever else happens, so reshapes there ride along free.
  let rideFrom = firstChangedIndex(unstubbed, s.messages) ?? s.messages.length;
  if (recordDue) rideFrom = Math.min(rideFrom, firstRecordIndex(s.messages, s.runStart) ?? s.messages.length);

  // Ephemeral re-reads leave; superseded copies leave where their cut pays.
  // Traced apart: an ephemeral removal is required, a superseded one chosen.
  const evictions = await freeEvictions(s, putBlob, rideFrom);
  rideFrom = evictions.rideFrom;
  if (evictions.reasons.includes('ephemeral')) triggers.push('ephemeral');
  if (evictions.reasons.includes('superseded')) triggers.push('working_set');

  // Card-only steps into the recap, when that frees more than the recap line
  // and pays for the cache it breaks. The fold runs on a copy; a held fold
  // leaves only content-addressed blobs behind and is weighed again next step.
  const foldTrial = s.messages.slice();
  const folded = await foldResidue(foldTrial, s.runStart, s.contextBudget, s.tools.definitions, s.recap, {
    keepFindingCalls: !s.flags.stateCard,
    stepOf,
    putBlob,
    requireSaving: true,
    traitsOf: s.traitsOf,
  });
  if (folded) {
    const cost = reshapeCost({
      before: s.messages,
      after: foldTrial,
      rideFrom,
      cachedThrough: s.cachedThrough,
      share: s.reshapeShare,
    });
    if (cost.pays) {
      s.messages.splice(0, s.messages.length, ...foldTrial);
      s.recap = folded.recap;
      traceFold(s, folded, 'residue');
      triggers.push('residue');
    } else {
      traceHeld(s, 'residue', cost);
    }
  }

  if (recordDue) {
    removeRecordMessages(s.messages, s.runStart);
    if (findings.length > 0) {
      s.messages.push(recordMessage(findings, s.contextBudget.recordCardTokens, s.recordBlobSha));
      s.recordedThrough = findings.length;
    }
    triggers.push('record');
  }
  // Every reshape above breaks the cached prefix at this step: one traced
  // boundary decision stands for all of them (invariant I3).
  if (triggers.length > 0) {
    tracePolicyDecision(s, 'boundary', triggers.map((trigger) => `boundary:${trigger}`), 'prompt reshaped at this step', {
      findingsInHistory: s.recordedThrough,
    });
  }
}

/**
 * A result the window guard may turn into a card (flags.windowGuard). Not:
 * live state or a sub-agent report (`never`, a child run to get back), a
 * restore of a stored result (the model asked for that exact text), a
 * change (its report is the receipt of an edit already made) or a command
 * (getting it back would mean running it again, which may not be safe).
 */
function deferrable(traits: ToolTraits | undefined): boolean {
  if (!traits) return true;
  if (traits.residency === 'never' || traits.restores) return false;
  return traits.effect !== 'subagent' && traits.effect !== 'change' && traits.effect !== 'command';
}

/** A tool row the window guard is about: where it is, which call, and what it holds. */
type GuardedRow = { index: number; toolCallId: string; name: string; rawArgs: string; content: string };

/**
 * Turn one row into a window card (flags.windowGuard): the full text goes to
 * the blob store first, so the card's sha restores it. Read dedupe forgets
 * the call (it recorded the result as seen while shaping it), admission
 * stops counting it as a use (asking again is not a repeat), and a row of
 * the same turn that dedupe answered "(unchanged …)" with this call as its
 * copy gets the same card, since the copy it pointed at is gone.
 */
async function deferRow(s: ResidencyView, row: GuardedRow): Promise<void> {
  const traits = s.traitsOf(row.name);
  const sha = await s.webSources.putBlob(row.content);
  const card = windowCard(row.name, row.rawArgs, traits, row.content, sha);
  s.messages[row.index] = { role: 'tool', tool_call_id: row.toolCallId, content: card };
  s.readDedupe.forget([row.toolCallId]);
  let args: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(row.rawArgs);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) args = parsed as Record<string, unknown>;
  } catch {
    // A call whose arguments do not parse never ran; nothing to uncount.
  }
  s.admission.forgetDeferredCall(row.name, args);
  const key = toolCallKey(row.name, args);
  const calls = toolCallIndex(s.messages);
  for (let i = s.runStart; i < s.messages.length; i++) {
    const message = s.messages[i];
    if (i === row.index || message?.role !== 'tool' || typeof message.content !== 'string') continue;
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
    s.messages[i] = { role: 'tool', tool_call_id: message.tool_call_id, content: card };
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
  result: { toolCallId: string; name: string; rawArgs: string; content: string },
): Promise<void> {
  if (result.content.length < MIN_EVICT_CHARS || !deferrable(s.traitsOf(result.name))) return;
  const guard = windowGuardTokens(s.contextBudget);
  if (estimatePromptTokens(s.messages, s.tools.definitions) <= guard) return;
  const putBlob = (text: string) => s.webSources.putBlob(text);
  if (await workingSetPass(s, putBlob, { marks: { high: guard, low: guard }, keepSteps: 1 })) {
    tracePolicyDecision(s, 'boundary', ['boundary:window', 'boundary:working_set'], 'turn past the window guard: earlier results left first');
  }
  if (estimatePromptTokens(s.messages, s.tools.definitions) <= guard) return;
  let index = -1;
  for (let i = s.messages.length - 1; i >= s.runStart; i--) {
    const message = s.messages[i];
    if (message?.role === 'tool' && message.tool_call_id === result.toolCallId) {
      index = i;
      break;
    }
  }
  if (index < 0) return;
  await deferRow(s, { index, ...result });
}

/**
 * Headroom kept below the input budget for the harness card, which is added
 * after this check (`withStateCard`): its findings section is bounded by
 * `recordCardTokens`, plus a few lines of state and advice.
 */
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
  const sendLimit = input - s.contextBudget.recordCardTokens - CARD_LINES_TOKENS;
  const estimate = () => estimatePromptTokens(s.messages, s.tools.definitions);
  const before = estimate();
  if (before <= sendLimit) return before;
  const putBlob = (text: string) => s.webSources.putBlob(text);
  // Down to the window guard: what is needed, plus the guard's headroom.
  const guard = windowGuardTokens(s.contextBudget);
  const marks = { high: guard, low: guard };
  const triggers = ['boundary:window'];
  if (await workingSetPass(s, putBlob, { marks, keepSteps: 2 })) triggers.push('boundary:working_set');
  if (estimate() > sendLimit) {
    // The last completed step's own results, largest first.
    const lastStep = s.iterations - 1;
    const calls = toolCallIndex(s.messages);
    const rows: GuardedRow[] = [];
    for (let i = s.runStart; i < s.messages.length; i++) {
      const message = s.messages[i];
      if (message?.role !== 'tool' || typeof message.content !== 'string') continue;
      if (s.task.callIteration(message.tool_call_id) !== lastStep) continue;
      const info = calls.get(message.tool_call_id);
      if (!info || message.content.length < MIN_EVICT_CHARS || message.content.startsWith('(')) continue;
      if (!deferrable(s.traitsOf(info.name))) continue;
      rows.push({ index: i, toolCallId: message.tool_call_id, name: info.name, rawArgs: info.args, content: message.content });
    }
    rows.sort((a, b) => b.content.length - a.content.length);
    for (const row of rows) {
      if (estimate() <= sendLimit) break;
      await deferRow(s, row);
      if (!triggers.includes('boundary:deferred')) triggers.push('boundary:deferred');
    }
  }
  const after = estimate();
  tracePolicyDecision(s, 'boundary', triggers, 'prompt over the input budget before a model call', {
    beforeTokens: before,
    afterTokens: after,
    sendLimit,
    stillOver: after > sendLimit,
  });
  return after;
}

/** The first record message of this run, or null when the record is not in the history yet. */
function firstRecordIndex(messages: ResidencyView['messages'], runStart: number): number | null {
  for (let i = runStart; i < messages.length; i++) {
    if (isRecordMessage(messages[i])) return i;
  }
  return null;
}

/** A reshape that did not pay for the cache it would break: traced, tried again next step. */
function traceHeld(s: ResidencyView, what: 'working_set' | 'residue', cost: ReshapeCost): void {
  tracePolicyDecision(s, 'guard', [`reshape_held:${what}`], 'would re-bill more cached tokens than it frees', {
    freedTokens: Math.round(cost.freedTokens),
    brokenTokens: Math.round(cost.brokenTokens),
    share: Math.round(s.reshapeShare * 100) / 100,
  });
}

/**
 * The window guard's working-set pass on the live prompt (`marks`: past
 * `high`, down to `low`; `keepSteps`: newest steps pinned, default the
 * budget's `inRunKeepToolResults`); true when it removed anything. Pressure,
 * not saving: it runs whatever the cache cost.
 */
async function workingSetPass(
  s: ResidencyView,
  putBlob: (text: string) => Promise<string>,
  options: { marks: { high: number; low: number }; keepSteps?: number },
): Promise<boolean> {
  const { keepSteps, marks } = options;
  const evicted = await manageWorkingSet(
    s.messages,
    s.runStart,
    keepSteps === undefined ? s.contextBudget : { ...s.contextBudget, inRunKeepToolResults: keepSteps },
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

/** What the working-set rules read from the run's task state. */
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

/**
 * The free working-set removals at a boundary. Ephemeral re-reads always
 * leave: the re-read budget already decided they may not stay, the model
 * was told the text leaves after this turn, and they sit at the tail of
 * the cached prompt, so the break costs little. Superseded copies are
 * optional (the newer copy is resident either way): each is kept only when
 * its cut pays for the cache it breaks (`chooseRemovals`); the rest are
 * traced as held and weighed again at the next step. Returns the new
 * break point.
 */
async function freeEvictions(
  s: ResidencyView,
  putBlob: (text: string) => Promise<string>,
  rideFrom: number,
): Promise<{ rideFrom: number; reasons: EvictionReason[] }> {
  const plan = planWorkingSet(
    s.messages,
    s.runStart,
    s.contextBudget,
    s.tools.definitions,
    s.traitsOf,
    workingSetView(s),
    { freeOnly: true },
  );
  if (!plan) return { rideFrom, reasons: [] };
  const required = plan.chosen.filter((planned) => planned.reason === 'ephemeral');
  const requiredFrom = Math.min(rideFrom, ...required.map((planned) => planned.candidate.index));
  const choice = chooseRemovals({
    messages: s.messages,
    removals: plan.chosen
      .filter((planned) => planned.reason !== 'ephemeral')
      .map((planned) => ({ index: planned.candidate.index, freedTokens: planned.freedTokens, planned })),
    rideFrom: requiredFrom,
    cachedThrough: s.cachedThrough,
    share: s.reshapeShare,
  });
  if (choice.held.length > 0) traceHeld(s, 'working_set', choice.cost);
  const apply = [...required, ...choice.made.map((made) => made.planned)];
  if (apply.length === 0) return { rideFrom, reasons: [] };
  const before = s.messages.slice();
  const evicted = await applyEvictions(s.messages, apply, putBlob, s.tools.definitions, plan.beforeTokens);
  if (!evicted) return { rideFrom, reasons: [] };
  commitEvictions(s, evicted);
  return {
    rideFrom: Math.min(rideFrom, firstChangedIndex(before, s.messages) ?? rideFrom),
    reasons: Object.keys(evicted.byReason) as EvictionReason[],
  };
}

/** What the run must know once an eviction is in the live prompt: dedupe, the ephemeral set, the trace. */
function commitEvictions(s: ResidencyView, evicted: EvictionResult): void {
  s.readDedupe.forget(evicted.toolCallIds);
  for (const id of evicted.toolCallIds) s.ephemeralCalls.delete(id);
  // One trace line per reason, so eval can tell superseded copies, cited
  // files and removals for the mark apart. Token counts are for the whole pass.
  for (const [reason, ids] of Object.entries(evicted.byReason) as Array<[EvictionReason, string[]]>) {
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

/**
 * Keep the whole task record recallable once it outgrows the card's record
 * budget: store it as a blob (again only when it changed) and keep the sha
 * on the run state for the card. Findings are never dropped from task
 * state; this makes the ones the card cannot show reachable at 0 calls'
 * search cost (one recall).
 */
/** The run's recap and its message at `runStart`, set together: the one place the recap is written after a fold. */
function setRecap(s: Pick<RunState, 'messages' | 'runStart' | 'recap'>, recap: Recap): void {
  s.recap = recap;
  s.messages[s.runStart] = renderRecap(recap);
}

async function storeRecordOverflow(s: ResidencyView, putBlob: (text: string) => Promise<string>): Promise<void> {
  if (!s.flags.stateCard) return;
  const full = recordOverflowText(s.task.snapshot().evidence.findings, s.contextBudget.recordCardTokens);
  if (full === null) return;
  const key = sha256Text(full);
  if (key === s.recordBlobKey) return;
  s.recordBlobSha = await putBlob(full);
  s.recordBlobKey = key;
}

/**
 * Forget what a fold removed and trace it. A folded skill load leaves its
 * instructions out of the prompt: the recap names the skill, so the model
 * loads it again before relying on it, and that reload is not counted as a
 * repeat.
 */
function traceFold(s: ResidencyView, fold: InRunCompactionResult, reason: 'residue' | 'hard_cap'): void {
  s.readDedupe.forget(fold.toolCallIds);
  const foldedSkills: string[] = [];
  for (const id of fold.toolCallIds) {
    const load = s.skillLoads.get(id);
    if (load && !foldedSkills.includes(load.name)) foldedSkills.push(load.name);
    s.skillLoads.delete(id);
  }
  if (foldedSkills.length > 0) {
    s.admission.forgetSkillLoads();
    const skills = [...fold.recap.skills, ...foldedSkills.filter((name) => !fold.recap.skills.includes(name))];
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
    s.contextBudget.inRunKeepToolResults > 1 ? [s.contextBudget.inRunKeepToolResults, 1] : [1];
  // Files edited in folded steps, newest edit last: those an earlier cut put
  // back, then each cut's own. Read again once the prompt is under the cap.
  const edited: string[] = s.recap?.files.map((file) => file.path) ?? [];
  let compacted = false;
  for (const keep of keeps) {
    // Old file contents are neither summarized nor carried: this cut puts back its own.
    const prior: Recap | null = s.recap ? { ...s.recap, files: [] } : null;
    const cut = runCut(s.messages, s.runStart, { ...s.contextBudget, inRunKeepToolResults: keep }, prior);
    if (!cut) continue;
    const before = estimate();
    edited.push(...changedFilesFrom(s.messages.slice(0, cut.cutEnd), cut.start, s.traitsOf, outcomeOf(s)));
    const summary = await summarizeRunSteps(s, cut, prior);
    const write = summary
      ? replaceRunWithRecap(s.messages, s.runStart, cut.start, cut.cutEnd, summary, prior)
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
    traceFold(s, { beforeTokens: before, afterTokens: after, ...write }, 'hard_cap');
    tracePolicyDecision(s, 'boundary', ['boundary:hard_cap'], 'forced mid-run compaction at the hard cap', {
      beforeTokens: before,
      afterTokens: after,
      cap: Math.round(cap),
    });
    if (after <= cap) {
      await restoreFilesAfterCut(s, newestLast(edited), cap - after);
      return null;
    }
  }
  return compacted
    ? `context still over the hard cap after mid-run compaction (${estimate()} of ${Math.round(cap)} tokens); the thread compacts before the next run`
    : `context over the hard cap (${estimate()} of ${Math.round(cap)} tokens) and this run has no removable steps: earlier turns fill the window; the thread compacts before the next run`;
}

/** What the run's record stored for a call. */
function outcomeOf(s: RunState): (toolCallId: string) => ToolOutcome | undefined {
  return (toolCallId) => s.record.outcomeOf(toolCallId);
}

/** Each path once, at its newest position (input and output: newest last). */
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

/**
 * After a mid-run compaction (Workspace runs): the current contents of the
 * files the folded steps edited join the recap, so the next step edits them
 * without reading them again. The compaction already broke the prefix at
 * this step, so this costs window only. Within `restoreFilesTokens` and half
 * the room left under the cap, so the run keeps room to continue.
 */
async function restoreFilesAfterCut(s: RunState, edited: readonly string[], room: number): Promise<void> {
  const budget = Math.min(restoreFilesTokens(s.contextBudget), room / 2);
  const files = await readRestoredFiles(s.config.workspaceRoot, edited, budget);
  if (files.length === 0 || !s.recap) return;
  setRecap(s, { ...s.recap, files });
  tracePolicyDecision(s, 'boundary', ['boundary:restore_files'], 'files the folded steps edited, put back after the hard cap', {
    files: files.length,
    tokens: Math.round(files.reduce((sum, file) => sum + file.content.length, 0) / CHARS_PER_TOKEN),
  });
}

/**
 * One tools-off call for the hard cap: the steps it folds ([start, cutEnd);
 * the newest steps stay in the prompt and are not summarized) as a sectioned
 * summary that folds in the prior recap's body, or null when the call failed
 * or the reply was not in shape (the caller then folds the same range
 * extractively).
 */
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
        retryable: (error) => !s.config.capacity?.limitReasonFor(error) && isTransientModelError(error),
        onRetry: (error) => {
          tracePolicyDecision(s, 'guard', ['model_retry'], `hard-cap summary call failed, retried once: ${errorText(error)}`);
        },
      },
    );
    const usageEstimated = s.budget.chargeOwn(turn.usage, estimatedPrompt, turn.content);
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
    return acceptRunSummary(turn.content ?? '', changedFilesFrom(folded, cut.start, s.traitsOf, outcomeOf(s)));
  } catch (error) {
    if (s.signal?.aborted) throw error;
    // The extractive recap is the fallback: no model call, nothing lost.
    return null;
  }
}
