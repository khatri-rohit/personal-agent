import { randomUUID } from 'node:crypto';

import {
  limitMessage,
  REPORT_MAX_CHARS,
  type ModelTurn,
  type TokenUsage,
} from '@agent/agent-models';

import { stubLiveToolResults } from '../context/assemble-context';
import { estimatePromptTokens } from '../model/estimate-prompt-tokens';
import type { ToolRegistry } from '../tools/types';
import {
  appendDurable,
  emitTurnCompleted,
  lastAssistantContent,
  noteLimit,
  pushHarnessNote,
  type CoreResult,
  type LoopConfig,
  type RunState,
} from './run-state';
import type { RunBudget } from './run-budget';
import { changeGate, failedCheckGate, planGate } from '../policy';
import { measureContextShape } from './context-shape';
import { callModelWithRetry, errorText, isTransientModelError } from './model-retry';
import { tracePolicyDecision } from './policy-trace';
import { OPEN_PLAN_WORK_NUDGE } from './steering-notes';
import { preview } from './tool-call-record';

/** Tools-off final call after a limit; doubles as the handoff the next run continues from. */
const LIMIT_HANDOFF_INSTRUCTION =
  'This run stopped at a limit; tools are off. If the request can be answered from the information above, answer it now and say what is uncertain. Otherwise write a short handoff for the next run: what is done (files changed, what was verified), what is left, and the exact next step.';

/**
 * The same handoff for a sub-agent (a run with a `report` tool): its answer
 * becomes the report the parent reads, so it asks for the report's shape
 * and size, with the gaps first-class.
 */
const REPORT_LIMIT_HANDOFF_INSTRUCTION = `This run stopped at a limit; tools are off and \`report\` can no longer be called. Write your report as plain text now, under ${REPORT_MAX_CHARS.toLocaleString('en-US')} characters in total (the parent reads that much; text past it is cut). Use this shape: 1) Status: partial, plus one line on where you stopped; 2) Findings: one line each with path:line evidence; 3) Open: what you could not find or verify and the exact next search. List the gaps even if the findings are short. No preamble, no repeated tool output.`;

/** Tools-off final call after the user skipped an offer_choice: a summary they can decide from. */
const DEFERRED_CHOICE_INSTRUCTION =
  'The user skipped your question to decide later; tools are off. Do not pick an option or continue the work. Write the reply they will decide from: 1) one or two lines on what was done so far and where it stopped; 2) the open question; 3) each option by its label: what it would do, its trade-offs (effort, risk, what it changes) and when it is the right pick; 4) your recommendation and why; 5) how to answer next time (for example "Go with <label>", several options, or other direction). Keep it scannable.';

/** First-stop note when edits have no check. Names the folder's command when known. */
export function stopCheckNote(command?: string): string {
  if (command) {
    return `No check has run since your last edit. Run \`${command}\` (this folder) now with run_terminal, or say plainly that the work is not verified.`;
  }
  return 'No check (build, typecheck, test or lint) has run since your last edit. Run the project check now with run_terminal, or say plainly that the work is not verified.';
}

export const STOP_CHECK_NOTE = stopCheckNote();

/** Tools-off rewrite after a second finish that still does not admit the gap. */
export const REWRITE_UNCHECKED_NOTE =
  'Tools are off. Do not claim the work is fixed, passing, or verified. Write the report: what changed, and that it is not verified. Short, no preamble.';

export const REWRITE_FAILED_CHECK_NOTE =
  'Tools are off. Do not claim the work is fixed, passing, or verified. Write the report: what changed, and what still fails. Short, no preamble.';

/**
 * What ending a run reads and writes. It writes the prompt (the final turn,
 * gate notes), `lastLimitReason`, `promptKeys`, and the gate counters
 * `stopChecked` and `planWorkNudges`.
 */
export type FinishView = Pick<
  RunState,
  | 'messages'
  | 'runStart'
  | 'runStartedAt'
  | 'runId'
  | 'iterations'
  | 'totalToolCalls'
  | 'lastLimitReason'
  | 'promptKeys'
  | 'stopChecked'
  | 'planWorkNudges'
  | 'posture'
  | 'flags'
  | 'contextBudget'
  | 'tools'
  | 'modelCall'
  | 'signal'
  | 'recorder'
  | 'trace'
  | 'emit'
> & {
  readonly config: Pick<LoopConfig, 'model' | 'onMessage' | 'contextReport' | 'hasOpenPlanWork' | 'isPlanScoped' | 'capacity'>;
  readonly budget: Pick<RunBudget, 'chargeOwn'>;
  readonly task: Pick<
    RunState['task'],
    'unchecked' | 'failedCheckAfterEdits' | 'proofCommand'
  >;
  readonly can: Pick<RunState['can'], 'check'>;
};

/**
 * The run's last step: the turn-completed and run-completed events and the
 * result, alike on every path. An incomplete run carries the limit noted
 * last; a completed one carries none.
 */
function endRun(
  s: FinishView,
  content: string,
  status: 'completed' | 'incomplete',
  usage?: TokenUsage,
): CoreResult {
  emitTurnCompleted(s, s.iterations, usage);
  const limit = status === 'incomplete' && s.lastLimitReason ? { limitReason: s.lastLimitReason } : {};
  s.emit?.({
    type: 'run.completed',
    runId: s.runId,
    iterations: s.iterations,
    toolCalls: s.totalToolCalls,
    ...(status === 'incomplete' ? { incomplete: true } : {}),
    ...limit,
  });
  return { runId: s.runId, content, iterations: s.iterations, toolCalls: s.totalToolCalls, status, ...limit };
}

/** The failed-check note: names the command that is red, so the model knows what to fix or report. */
export function failedCheckNote(command: string, exitCode: number | undefined): string {
  return `The last check after your edits failed (\`${command}\` exited ${exitCode ?? 'non-zero'}). Fix it and run the check again with run_terminal, or say plainly what still fails.`;
}

/** The change done gate (policy/finish changeGate) over this run's state. */
function uncheckedDone(s: FinishView, answer: string) {
  return changeGate({
    enabled: s.flags.stopCheck,
    alreadySent: s.stopChecked,
    posture: s.posture,
    unchecked: s.task.unchecked,
    canRunChecks: s.can.check,
    answer,
  });
}

/** The failed-check done gate over this run's state. */
function failedCheckDone(s: FinishView, answer: string) {
  return failedCheckGate({
    enabled: s.flags.stopCheck,
    alreadySent: s.stopChecked,
    posture: s.posture,
    failedCheck: s.task.failedCheckAfterEdits !== null,
    answer,
  });
}

/** Tools-off final answer with a fresh message lifecycle (never reuse the tool-turn id). */
async function finalizeAnswer(
  s: FinishView,
  instruction: string,
): Promise<{ content: string; usage?: TokenUsage }> {
  const { runId, emit, recorder } = s;
  let finalMessageId = randomUUID();
  const onTextDelta = (delta: string) => {
    emit?.({
      type: 'assistant.delta',
      runId,
      messageId: finalMessageId,
      delta,
    });
  };

  emit?.({ type: 'assistant.started', runId, messageId: finalMessageId });

  // The instruction joins the live `messages` only: it is loop control
  // flow, not a durable turn, so it must never hit onMessage.
  pushHarnessNote(s, instruction);
  const noTools: ToolRegistry = { definitions: [], byName: new Map() };
  // The tool-less finalize prompt is everything in `messages` right now.
  const estimatedPrompt = estimatePromptTokens(s.messages);
  // Measured like every other call, so a run that ends on a limit has no
  // unmeasured last call.
  const measured = measureContextShape(s.messages, s.runStart, s.promptKeys);
  s.promptKeys = measured.keys;
  s.trace({ type: 'context_shape', runId, iteration: s.iterations, ...measured.shape });
  s.trace({
    type: 'llm_request',
    runId,
    iteration: s.iterations,
    estimatedPromptTokens: estimatedPrompt,
    final: true,
    ...(recorder ? { input: recorder.input(s.messages, noTools) } : {}),
  });

  // duration = model-call + stream time; excludes tool execution (on ToolCompleted).
  const startedAt = Date.now();
  const turn = await callModelWithRetry(
    () => s.modelCall(s.config.model, s.messages, noTools, onTextDelta, s.signal),
    {
      ...(s.signal ? { signal: s.signal } : {}),
      retryable: (error) => !s.config.capacity?.limitReasonFor(error) && isTransientModelError(error),
      onRetry: (error) => {
        tracePolicyDecision(s, 'guard', ['model_retry'], `final call failed, retried once: ${errorText(error)}`);
        finalMessageId = randomUUID();
        emit?.({ type: 'assistant.started', runId, messageId: finalMessageId });
      },
    },
  );
  const content = turn.content ?? '';
  const durationMs = Date.now() - startedAt;
  const usageEstimated = s.budget.chargeOwn(turn.usage, estimatedPrompt, turn.content);
  s.trace({
    type: 'llm_response',
    runId,
    iteration: s.iterations,
    finishReason: turn.finishReason,
    hasToolCalls: false,
    contentPreview: content ? preview(content) : undefined,
    ...(turn.usage ? { usage: turn.usage } : {}),
    ...(turn.providerUsage ? { providerUsage: turn.providerUsage } : {}),
    durationMs,
    ...(usageEstimated ? { usageEstimated } : {}),
    final: true,
    ...(recorder ? { output: recorder.output(turn) } : {}),
  });

  await appendDurable(
    s,
    {
      role: 'assistant',
      content,
    },
    { durationMs, runDurationMs: Date.now() - s.runStartedAt, messageId: finalMessageId },
  );

  emit?.({
    type: 'assistant.completed',
    runId,
    messageId: finalMessageId,
    content,
    durationMs,
  });

  return { content, usage: turn.usage };
}

/**
 * Account capacity ran out (or is about to). No final model call: it would
 * fail or spend the last of the allowance. The ledger and plan carry the
 * state; the next run continues from them.
 */
export function finishPaused(s: FinishView, reason: string): CoreResult {
  noteLimit(s, limitMessage('limit.capacity', reason));
  return endRun(s, lastAssistantContent(s), 'incomplete');
}

/**
 * The hard cap could not make room: this run's own steps are folded and
 * earlier turns still fill the window. No final model call (the prompt is
 * past the cap). The ledger and plan carry the state; the host compacts the
 * thread after this run (it skips only cancelled runs), so the next run
 * continues from a smaller thread.
 */
export function finishContextFull(s: FinishView, detail: string): CoreResult {
  noteLimit(s, limitMessage('limit.context', detail));
  return endRun(s, lastAssistantContent(s), 'incomplete');
}

export async function completeAfterLimit(s: FinishView): Promise<CoreResult> {
  stubLiveToolResults(s.messages, s.contextBudget, s.runStart, s.flags);
  const final = await finalizeAnswer(
    s,
    s.tools.byName.has('report') ? REPORT_LIMIT_HANDOFF_INSTRUCTION : LIMIT_HANDOFF_INSTRUCTION,
  );
  return endRun(s, final.content, 'incomplete', final.usage);
}

/**
 * The user skipped an offer_choice: they will decide later, so the run
 * ends with a tools-off summary of the open choice, not as incomplete.
 */
export async function completeAfterDeferredChoice(s: FinishView): Promise<CoreResult> {
  stubLiveToolResults(s.messages, s.contextBudget, s.runStart, s.flags);
  const final = await finalizeAnswer(s, DEFERRED_CHOICE_INSTRUCTION);
  return endRun(s, final.content, 'completed', final.usage);
}

/** A tool (sub-agent `report`) asked to end the run with this answer. */
export async function finishRequestedStop(
  s: FinishView,
  content: string,
  lastUsage?: TokenUsage,
): Promise<CoreResult> {
  await appendDurable(
    s,
    { role: 'assistant', content },
    { runDurationMs: Date.now() - s.runStartedAt },
  );
  return endRun(s, content, 'completed', lastUsage);
}

/**
 * A model turn with no tool calls: the final answer. Returns null when the
 * loop should take another turn (one nudge while plan todos are open).
 */
export async function settleFinalAnswer(
  s: FinishView,
  turn: ModelTurn,
  messageId: string,
  durationMs: number,
): Promise<CoreResult | null> {
  const { runId, emit } = s;
  // durationMs is this call; runDurationMs is the whole run the user waited for.
  await appendDurable(
    s,
    {
      role: 'assistant',
      content: turn.content ?? '',
    },
    { durationMs, runDurationMs: Date.now() - s.runStartedAt, messageId },
  );

  emit?.({
    type: 'assistant.completed',
    runId,
    messageId,
    content: turn.content,
    durationMs,
  });

  if (turn.finishReason === 'stop') {
    const result = turn.content ?? '';
    const unchecked = uncheckedDone(s, result);
    if (unchecked === 'nudge') {
      s.stopChecked = true;
      pushHarnessNote(s, stopCheckNote(s.task.proofCommand));
      s.trace({ type: 'stop_check', runId, iteration: s.iterations });
      tracePolicyDecision(s, 'finish', ['done_gate:unchecked'], 'edits not followed by a check');
      emitTurnCompleted(s, s.iterations, turn.usage);
      return null;
    }
    if (unchecked === 'rewrite') {
      const final = await finalizeAnswer(s, REWRITE_UNCHECKED_NOTE);
      return endRun(s, final.content, 'completed', final.usage);
    }
    const failed = s.task.failedCheckAfterEdits;
    const failedDone = failedCheckDone(s, result);
    if (failed && failedDone === 'nudge') {
      s.stopChecked = true;
      pushHarnessNote(s, failedCheckNote(failed.command, failed.exitCode));
      s.trace({ type: 'stop_check', runId, iteration: s.iterations });
      tracePolicyDecision(s, 'finish', ['done_gate:check_failed'], 'last check after edits failed');
      emitTurnCompleted(s, s.iterations, turn.usage);
      return null;
    }
    if (failed && failedDone === 'rewrite') {
      const final = await finalizeAnswer(s, REWRITE_FAILED_CHECK_NOTE);
      return endRun(s, final.content, 'completed', final.usage);
    }
    const openPlanWork = s.config.hasOpenPlanWork
      ? await s.config.hasOpenPlanWork()
      : false;

    const scoped = openPlanWork && s.config.isPlanScoped ? await s.config.isPlanScoped() : false;
    const plan = planGate({ openPlanWork, nudges: s.planWorkNudges, posture: s.posture, scoped });
    if (plan === 'nudge') {
      s.planWorkNudges += 1;
      pushHarnessNote(s, OPEN_PLAN_WORK_NUDGE);
      tracePolicyDecision(s, 'finish', ['done_gate:open_plan'], 'open todos remain on the plan');
      emitTurnCompleted(s, s.iterations, turn.usage);
      return null;
    }

    if (plan === 'stop') {
      noteLimit(s, limitMessage('limit.plan', 'Open plan todos remain'));
      return endRun(s, result, 'incomplete', turn.usage);
    }
    return endRun(s, result, 'completed', turn.usage);
  }

  // The answer is cut off (or filtered): it is kept, but the run ends
  // incomplete with a reason that says so, never as a finished answer.
  noteLimit(
    s,
    limitMessage(
      'limit.finish',
      turn.finishReason === 'length'
        ? 'answer cut off at the output length limit'
        : `unexpected finish reason: ${turn.finishReason}`,
    ),
  );
  return endRun(s, turn.content ?? '', 'incomplete', turn.usage);
}
