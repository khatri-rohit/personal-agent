/**
 * Done gates: what an answer needs before the run may end, per evidence
 * type. A change needs a check after its last edit; steps the run took on
 * need to be finished or dropped. Each gate sends the run back once, with a
 * reason, and never blocks a second time (progress beats perfection): after
 * that the answer stands. A question to the user is a good answer too.
 *
 * Research has no gate: "every requested topic covered" needs topics the
 * harness cannot know without asking the model to declare them.
 */

const CLAIMS_SUCCESS = /\b(works|working now|passes|passing|fixed|verified|succeeds|all tests pass)\b/i;
const ADMITS_UNVERIFIED =
  /\b(not verified|unverified|could not verify|couldn't verify|did not verify|didn't verify|not tested|untested)\b/i;

export function changeGate(input: {
  enabled: boolean;
  alreadySent: boolean;
  posture: string;
  unchecked: boolean;
  canRunChecks: boolean;
  answer: string;
}): boolean {
  return (
    input.enabled &&
    !input.alreadySent &&
    input.posture === 'agent' &&
    input.unchecked &&
    input.canRunChecks &&
    CLAIMS_SUCCESS.test(input.answer) &&
    !ADMITS_UNVERIFIED.test(input.answer)
  );
}

const ADMITS_FAILURE =
  /\b(still fail(s|ing)?|(is|are) (still )?failing|fails? (on|in|because)|pre-?existing (failure|fail)|unrelated (failure|fail))\b/i;

export function failedCheckGate(input: {
  enabled: boolean;
  alreadySent: boolean;
  posture: string;
  failedCheck: boolean;
  answer: string;
}): boolean {
  return (
    input.enabled &&
    !input.alreadySent &&
    input.posture === 'agent' &&
    input.failedCheck &&
    CLAIMS_SUCCESS.test(input.answer) &&
    !ADMITS_UNVERIFIED.test(input.answer) &&
    !ADMITS_FAILURE.test(input.answer)
  );
}

export function planGate(input: {
  enabled: boolean;
  alreadySent: boolean;
  posture: string;
  openSteps: number;
}): boolean {
  return (
    input.enabled &&
    !input.alreadySent &&
    input.posture === 'agent' &&
    input.openSteps > 0
  );
}
