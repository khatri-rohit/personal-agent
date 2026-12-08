/**
 * Done gates: what an answer needs before the run may end, per evidence
 * type. A change needs a check after its last edit; a red check is not
 * verified; open plan todos need to be finished or updated.
 *
 * Unchecked or red-check finishes: one tools-on nudge, then a tools-off
 * rewrite that must not claim success. An answer that says the work is
 * not verified (or still failing) may end. Ask/Plan and runs that cannot
 * run a check pass.
 *
 * Research has no gate: "every requested topic covered" needs topics the
 * harness cannot know without asking the model to declare them.
 */

/** Honest exit: the report does not claim the unverified work succeeded. */
const ADMITS_UNVERIFIED =
  /\b(not verified|unverified|could not verify|couldn't verify|did not verify|didn't verify|not tested|untested)\b/i;

/**
 * The answer says the code still fails, so it is not claiming more than the
 * check showed. Present tense only: "the tests failed before, now fixed"
 * describes the past and must not let a red check pass.
 */
const ADMITS_FAILURE =
  /\b(still fail(s|ing)?|(is|are) (still )?failing|fails? (on|in|because)|pre-?existing (failure|fail)|unrelated (failure|fail))\b/i;

/** What a done gate tells the finish path to do. */
export type DoneGate = 'pass' | 'nudge' | 'rewrite';

function dishonestFinish(alreadySent: boolean): DoneGate {
  return alreadySent ? 'rewrite' : 'nudge';
}

/**
 * Change gate: an Agent run with edits not followed by a check cannot end
 * until a check has run, or the answer says the work is not verified.
 */
export function changeGate(input: {
  enabled: boolean;
  alreadySent: boolean;
  posture: string;
  unchecked: boolean;
  canRunChecks: boolean;
  answer: string;
}): DoneGate {
  if (
    !input.enabled ||
    input.posture !== 'agent' ||
    !input.unchecked ||
    !input.canRunChecks
  ) {
    return 'pass';
  }
  if (ADMITS_UNVERIFIED.test(input.answer)) return 'pass';
  return dishonestFinish(input.alreadySent);
}

/**
 * Failed-check gate: a red check after edits is not verified. The run may
 * end only when the answer admits the failure or that it is unverified.
 */
export function failedCheckGate(input: {
  enabled: boolean;
  alreadySent: boolean;
  posture: string;
  failedCheck: boolean;
  answer: string;
}): DoneGate {
  if (!input.enabled || input.posture !== 'agent' || !input.failedCheck) {
    return 'pass';
  }
  if (ADMITS_UNVERIFIED.test(input.answer) || ADMITS_FAILURE.test(input.answer)) {
    return 'pass';
  }
  return dishonestFinish(input.alreadySent);
}

/**
 * Plan gate: open todos send an Agent run back once. With a scope recorded
 * (what the user's request covers) the open todos are the scope's, and a
 * run still leaving them after the nudge ends on its plan limit. Without a
 * scope the harness cannot know which todos the user asked for ("is phase
 * 1 done?" must not end incomplete because phases 2–10 are open), so after
 * the one nudge the answer stands. A read-only run (Plan, Ask) passes: it
 * cannot work on the todos.
 */
export function planGate(input: {
  openPlanWork: boolean;
  nudges: number;
  posture: string;
  /** A scope is recorded on the plan. */
  scoped: boolean;
}): 'pass' | 'nudge' | 'stop' {
  if (input.posture !== 'agent' || !input.openPlanWork) return 'pass';
  if (input.nudges < 1) return 'nudge';
  return input.scoped ? 'stop' : 'pass';
}
