/** What every pass that rewrites the live prompt shares: the prompt as they read it, and the books kept when results leave. */
import { renderRecap, type Recap, type RecapWrite } from '../context/recap';
import type { RunPrompt } from '../context/run-prompt';
import type {
  EvictionReason,
  EvictionResult,
  WorkingSetView,
} from '../context/working-set';
import { estimatePromptTokens } from '../model/estimate-prompt-tokens';
import type { RunState } from './run-state';
import { traceStep } from './trace-step';

/** Tokens of the live prompt, tool definitions included. */
export function promptTokens(s: RunState): number {
  return estimatePromptTokens(s.prompt.list, s.tools.definitions);
}

/** The live prompt for a reshaping pass; `keepSteps` overrides how many newest steps it leaves alone. */
export function runPrompt(
  s: RunState,
  keepSteps = s.contextBudget.inRunKeepToolResults,
): RunPrompt {
  return {
    messages: s.prompt.list,
    runStart: s.prompt.runStart,
    budget: { ...s.contextBudget, inRunKeepToolResults: keepSteps },
    tools: s.tools.definitions,
    traitsOf: s.traitsOf,
  };
}

/** What the run knows about its results, for choosing which leave. */
export function workingSetView(s: RunState): WorkingSetView {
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

/** Results left the prompt: a repeat of one is a restore now, not a duplicate. */
export function commitEvictions(s: RunState, evicted: EvictionResult): void {
  s.readDedupe.forget(evicted.toolCallIds);
  for (const id of evicted.toolCallIds) s.ephemeralCalls.delete(id);
  for (const [reason, ids] of Object.entries(evicted.byReason) as Array<
    [EvictionReason, string[]]
  >) {
    traceStep(s, {
      type: 'context_evicted',
      evicted: ids.length,
      beforeTokens: evicted.beforeTokens,
      afterTokens: evicted.afterTokens,
      toolCallIds: ids,
      reason,
    });
  }
}

/** Put a recap in place of the one the prompt has. */
export function setRecap(s: RunState, recap: Recap): void {
  s.recap = recap;
  s.prompt.replaceAt(s.prompt.runStart, renderRecap(recap));
}

/** Steps left for the recap: keep the names of the skills they had loaded, and trace it. */
export function commitFold(
  s: RunState,
  fold: RecapWrite & { beforeTokens: number; afterTokens: number },
  reason: 'residue' | 'hard_cap',
): void {
  s.recap = fold.recap;
  s.readDedupe.forget(fold.toolCallIds);
  const skills = new Set(fold.recap.skills);
  let lostSkill = false;
  for (const id of fold.toolCallIds) {
    const name = s.skillLoads.get(id);
    if (name === undefined) continue;
    skills.add(name);
    s.skillLoads.delete(id);
    lostSkill = true;
  }
  if (lostSkill) {
    s.admission.forgetSkillLoads();
    setRecap(s, { ...fold.recap, skills: [...skills] });
  }
  traceStep(s, {
    type: 'context_compacted_inrun',
    beforeTokens: fold.beforeTokens,
    afterTokens: fold.afterTokens,
    toolCallIds: fold.toolCallIds,
    reason,
  });
}
