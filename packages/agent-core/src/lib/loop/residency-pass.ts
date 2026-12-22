/** Shrink the live prompt after a tool turn: what must leave, then what is worth the cache it breaks. */
import { CARD_MARKS, type TaskFinding } from '@agent/agent-models';

import { planResidueFold } from '../context/recap';
import {
  firstChangedIndex,
  type CacheTerms,
  type ReshapeCost,
} from '../context/reshape-cost';
import type { PutBlob } from '../context/run-prompt';
import {
  applyEvictions,
  planFreeWorkingSet,
  type EvictionReason,
} from '../context/working-set';
import { sha256Text } from '../shared/sha256';
import { recordOverflowText } from '../state/record-view';
import { recordDeltaTokens, recordMessage } from './record-message';
import {
  commitEvictions,
  commitFold,
  runPrompt,
  workingSetView,
} from './reshape';
import type { RunState } from './run-state';
import { tracePolicyDecision } from './trace-step';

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
export async function manageResidency(s: RunState): Promise<void> {
  const triggers: string[] = [];
  const { taskRecord } = s;
  const unstubbed = s.prompt.list.slice();
  const stubbed = s.prompt.stub(s.contextBudget, s.flags, (id) =>
    s.readDedupe.forget([id]),
  );
  if (stubbed > 0) triggers.push('stub');

  const putBlob: PutBlob = (text) => s.webSources.putBlob(text);
  const findings = s.flags.stateCard ? s.task.snapshot().evidence.findings : [];
  await storeRecordOverflow(s, findings, putBlob);
  const recordDue =
    findings.length > taskRecord.inHistory &&
    recordDeltaTokens(findings, taskRecord.inHistory) >=
      CARD_MARKS.recordDeltaTokens;

  let rideFrom =
    firstChangedIndex(unstubbed, s.prompt.list) ?? s.prompt.list.length;
  if (recordDue)
    rideFrom = Math.min(
      rideFrom,
      s.prompt.recordIndex() ?? s.prompt.list.length,
    );

  const evictions = await freeEvictions(s, putBlob, rideFrom);
  rideFrom = evictions.rideFrom;
  if (evictions.reasons.includes('ephemeral')) triggers.push('ephemeral');
  if (evictions.reasons.includes('superseded')) triggers.push('working_set');

  const residue = await planResidueFold(
    runPrompt(s),
    s.recap,
    {
      keepFindingCalls: !s.flags.stateCard,
      stepOf: (toolCallId) => s.task.callIteration(toolCallId),
      putBlob,
    },
    cacheTerms(s, rideFrom),
  );
  if (residue?.kind === 'apply') {
    s.prompt.replaceAll(residue.after);
    commitFold(s, residue.folded, 'residue');
    triggers.push('residue');
  } else if (residue?.kind === 'hold') {
    traceHeld(s, 'residue', residue.cost);
  }

  if (recordDue) {
    s.prompt.removeRecords();
    s.prompt.append(
      recordMessage(
        findings,
        s.contextBudget.recordCardTokens,
        taskRecord.overflowSha,
      ),
    );
    taskRecord.inHistory = findings.length;
    triggers.push('record');
  }
  if (triggers.length > 0) {
    tracePolicyDecision(
      s,
      'boundary',
      triggers.map((trigger) => `boundary:${trigger}`),
      'prompt reshaped at this step',
      { findingsInHistory: taskRecord.inHistory },
    );
  }
}

function traceHeld(
  s: RunState,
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

/** Remove what costs nothing to lose; returns where the prefix is broken now, and why results left. */
async function freeEvictions(
  s: RunState,
  putBlob: PutBlob,
  rideFrom: number,
): Promise<{ rideFrom: number; reasons: EvictionReason[] }> {
  const plan = planFreeWorkingSet(
    runPrompt(s),
    workingSetView(s),
    cacheTerms(s, rideFrom),
  );
  if (!plan) return { rideFrom, reasons: [] };
  if (plan.held) traceHeld(s, 'working_set', plan.cost);
  if (plan.apply.length === 0) return { rideFrom, reasons: [] };
  const before = s.prompt.list.slice();
  const evicted = await applyEvictions(
    runPrompt(s),
    plan.apply,
    putBlob,
    plan.beforeTokens,
  );
  if (!evicted) return { rideFrom, reasons: [] };
  commitEvictions(s, evicted);
  return {
    rideFrom: Math.min(
      rideFrom,
      firstChangedIndex(before, s.prompt.list) ?? rideFrom,
    ),
    reasons: Object.keys(evicted.byReason) as EvictionReason[],
  };
}

/** A record too long for the card is stored whole, so the card can name its sha. */
async function storeRecordOverflow(
  s: RunState,
  findings: TaskFinding[],
  putBlob: PutBlob,
): Promise<void> {
  if (!s.flags.stateCard) return;
  const full = recordOverflowText(findings, s.contextBudget.recordCardTokens);
  if (full === null) return;
  const key = sha256Text(full);
  if (key === s.taskRecord.overflowKey) return;
  s.taskRecord.overflowSha = await putBlob(full);
  s.taskRecord.overflowKey = key;
}

function cacheTerms(s: RunState, rideFrom: number): CacheTerms {
  return {
    rideFrom,
    cachedThrough: s.prompt.cachedThrough,
    share: s.reshapeShare,
  };
}
