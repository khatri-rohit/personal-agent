/** Final answers, limit handoffs, pauses, and requested stops. */
import { randomUUID } from 'node:crypto';

import {
  limitMessage,
  REPORT_MAX_CHARS,
  type ModelTurn,
  type TokenUsage,
} from '@agent/agent-models';

import { stubLiveToolResults } from '../context/assemble-context';
import { estimatePromptTokens } from '../model/estimate-prompt-tokens';
import { noTools } from '../tools/types';
import {
  appendDurable,
  emitTurnCompleted,
  lastAssistantContent,
  noteLimit,
  pushHarnessNote,
  showToolImages,
  type CoreResult,
  type RunState,
} from './run-state';
import { changeGate, failedCheckGate, planGate } from '../policy';
import { callModel, type StreamMessage } from './call-model';
import { measureContextShape } from './context-shape';
import { tracePolicyDecision } from './policy-trace';
import { OPEN_PLAN_WORK_NUDGE } from './steering-notes';

const LIMIT_HANDOFF_INSTRUCTION =
  'This run stopped at a limit; tools are off. If the request can be answered from the information above, answer it now and say what is uncertain. Otherwise write a short handoff for the next run: what is done (files changed, what was verified), what is left, and the exact next step.';

const REPORT_LIMIT_HANDOFF_INSTRUCTION = `This run stopped at a limit; tools are off and \`report\` can no longer be called. Write your report as plain text now, under ${REPORT_MAX_CHARS.toLocaleString('en-US')} characters in total (the parent reads that much; text past it is cut). Use this shape: 1) Status: partial, plus one line on where you stopped; 2) Findings: one line each with path:line evidence; 3) Open: what you could not find or verify and the exact next search. List the gaps even if the findings are short. No preamble, no repeated tool output.`;

const DEFERRED_CHOICE_INSTRUCTION =
  'The user skipped your question to decide later; tools are off. Do not pick an option or continue the work. Write the reply they will decide from: 1) one or two lines on what was done so far and where it stopped; 2) the open question; 3) each option by its label: what it would do, its trade-offs (effort, risk, what it changes) and when it is the right pick; 4) your recommendation and why; 5) how to answer next time (for example "Go with <label>", several options, or other direction). Keep it scannable.';

/** First-stop note when a success claim has no check. Names the folder's check when known. */
export function stopCheckNote(command?: string): string {
  const check = command ? `the check (for example \`${command}\`)` : 'the project check';
  return `Your answer reports success, but no check (build, typecheck, test or lint) has run since your last edit. Run ${check} now, or say plainly what is not verified.`;
}

export const STOP_CHECK_NOTE = stopCheckNote();

export type FinishView = RunState;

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
  return `Your answer reports success, but the last check after your edits failed (\`${command}\` exited ${exitCode ?? 'non-zero'}). Fix it and run the check again, or say plainly what still fails.`;
}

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

function failedCheckDone(s: FinishView, answer: string) {
  return failedCheckGate({
    enabled: s.flags.stopCheck,
    alreadySent: s.stopChecked,
    posture: s.posture,
    failedCheck: s.task.failedCheckAfterEdits !== null,
    answer,
  });
}

async function finalizeAnswer(
  s: FinishView,
  instruction: string,
): Promise<{ content: string; usage?: TokenUsage }> {
  const { runId, emit } = s;
  const stream: StreamMessage = {
    id: randomUUID(),
    restarted: (id) => {
      emit?.({ type: 'assistant.started', runId, messageId: id });
    },
  };
  emit?.({ type: 'assistant.started', runId, messageId: stream.id });

  pushHarnessNote(s, instruction);
  const toolsOff = noTools();
  const estimatedPrompt = estimatePromptTokens(s.messages);
  const measured = measureContextShape(s.messages, s.runStart, s.promptKeys);
  s.promptKeys = measured.keys;
  s.trace({ type: 'context_shape', runId, iteration: s.iterations, ...measured.shape });

  const { turn, durationMs } = await callModel(s, {
    messages: s.messages,
    tools: toolsOff,
    estimatedPrompt,
    what: 'final call',
    final: true,
    stream,
  });
  const content = turn.content ?? '';

  await appendDurable(
    s,
    {
      role: 'assistant',
      content,
    },
    { durationMs, runDurationMs: Date.now() - s.runStartedAt, messageId: stream.id },
  );

  emit?.({
    type: 'assistant.completed',
    runId,
    messageId: stream.id,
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
  showToolImages(s);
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
  showToolImages(s);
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
    if (uncheckedDone(s, result)) {
      s.stopChecked = true;
      pushHarnessNote(s, stopCheckNote(s.task.proofCommand));
      s.trace({ type: 'stop_check', runId, iteration: s.iterations });
      tracePolicyDecision(s, 'finish', ['done_gate:unchecked'], 'claims success with edits not followed by a check');
      emitTurnCompleted(s, s.iterations, turn.usage);
      return null;
    }
    const failed = s.task.failedCheckAfterEdits;
    if (failed && failedCheckDone(s, result)) {
      s.stopChecked = true;
      pushHarnessNote(s, failedCheckNote(failed.command, failed.exitCode));
      s.trace({ type: 'stop_check', runId, iteration: s.iterations });
      tracePolicyDecision(s, 'finish', ['done_gate:check_failed'], 'claims success after the last check failed');
      emitTurnCompleted(s, s.iterations, turn.usage);
      return null;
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
