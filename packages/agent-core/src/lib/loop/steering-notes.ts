/** Budget, stall, and advisor notes — on the harness card or appended when the card is off. */
import type { PlanTodo } from '@agent/agent-models';

import { estimatePromptTokens } from '../model/estimate-prompt-tokens';
import { EVIDENCE_WORDS } from '../policy';
import type { RunState } from './run-state';
import { traceStep } from './trace-step';

/** Asks, and does not order: only the model knows whether the user's request covers these steps. */
export function openStepsNudge(open: PlanTodo[]): string {
  const names = open.map((todo) => `${todo.content} (${todo.id})`).join('; ');
  return `These steps of the plan are still open: ${names}. If the user's current request covers a step, finish it, or drop it with a reason (todo drop). If a step is done, report it (todo done). If the request does not cover them, leave them open, answer, and name them as what remains. If you need the user's answer first, ask your question again and stop.`;
}

export const BUDGET_NUDGE =
  'Run budget nearly spent. Finish the current step, run verification once, and report what is done and what is left. Do not start new work.';

export const ADVISOR_HINT =
  'The same command produced the same result twice. If you are stuck, delegate to the advisor profile with the specific question instead of retrying.';

/** The budget warning, once, when the run nears its prompt cap; its note when the card is off. */
export function budgetNote(s: RunState): string | null {
  const warning = s.budget.takeWarning();
  if (!warning) return null;
  traceStep(s, {
    type: 'budget_warning',
    reason: 'prompt tokens',
    promptTokens: warning.spent,
    limitPromptTokens: warning.limit,
  });
  return s.flags.stateCard ? null : BUDGET_NUDGE;
}

/** The stall nudge, once per stall; its note when the card is off. */
export function progressNote(s: RunState): string | null {
  const stall = s.steering.takeStallNudge();
  if (!stall) return null;
  const { idle, max } = stall;
  const spent = s.budget.spent();
  traceStep(s, {
    type: 'stall_nudge',
    idleTokens: idle,
    promptTokens: spent,
    limitPromptTokens: max,
  });
  if (s.flags.stateCard) return null;
  const perCall = Math.max(
    1,
    estimatePromptTokens(s.prompt.list, s.tools.definitions),
  );
  const callsLeft = Math.floor(Math.max(0, max - spent) / perCall);
  const delegate = s.can.delegate
    ? ' If one specific fact is still missing, delegate(explore) with that question instead of searching more yourself.'
    : '';
  return `${Math.round(idle / 1000)}k prompt tokens (${Math.round((idle / max) * 100)}% of this run's budget) went to steps with no new evidence (${EVIDENCE_WORDS}). About ${callsLeft} model calls remain at the current context size. Act on what you have: make the change if one was asked; otherwise answer from what you have confirmed.${delegate}`;
}

/** The advisor hint after a near-stuck outcome, once per run; its note when the card is off. */
export function advisorNote(s: RunState): string | null {
  if (s.advisorHinted || !s.can.delegate) return null;
  s.advisorHinted = true;
  if (!s.flags.stateCard) return ADVISOR_HINT;
  s.advisories.push(ADVISOR_HINT);
  return null;
}
