/** Admit, gate, stage, and execute one model turn's tool calls. */
import type { ChatCompletionMessageToolCall } from 'openai/resources/chat/completions';

import {
  errorText, ChoiceSkipped,
  limitMessage,
  type ModelTurn,
  type ToolStage,
} from '@agent/agent-models';

import { toolStage } from '../tools/traits';
import type { Tool } from '../tools/types';
import { REPEAT_BLOCKED, type AdmissionRun, type Verdict } from './admission';
import { PAGE_TURN_STOPPED } from './page-run';
import { manageResidency } from './residency-pass';
import {
  emitTurnCompleted,
  noteLimit,
  pushHarnessNote,
  raiseForBrowser,
  toolArgsPreview,
  type CoreResult,
  type RunState,
} from './run-state';
import { advisorNote, budgetNote, progressNote } from './steering-notes';
import { throwIfAborted, ToolTimeout, withTimeout } from './timeout';
import { preview } from './tool-call-record';
import { buildToolContext } from './tool-context';
import { changeSucceeded, shapeToolResult } from './tool-result';
import { tracePolicyDecision, traceStep } from './trace-step';
import {
  completeAfterDeferredChoice,
  completeAfterLimit,
  finishRequestedStop,
} from './turn-finish';
import { guardResultWindow } from './window-guard';

const USER_SKIPPED_CHOICE =
  'User skipped this choice to decide later. Do not pick an option or continue work that depends on it.';

const RESULT_PREVIEW_MAX = 20_000;

const SKIP_LIMIT_REACHED = limitMessage(
  'limit.tools',
  'Skipped: tool call limit reached.',
);

type ReadyToolCall = {
  toolCall: ChatCompletionMessageToolCall;
  toolName: string;
  tool: Tool;
  args: Record<string, unknown>;
};

type AdmitResult =
  | { kind: 'ready'; call: ReadyToolCall }
  | { kind: 'filled' }
  | {
      kind: 'halt';
      reason: 'limit' | 'repeat';
      toolCall: ChatCompletionMessageToolCall;
    };

type BatchOutcome = 'ok' | 'deferred' | 'halted';

function isPageCall(s: RunState, call: ReadyToolCall): boolean {
  return s.traitsOf(call.toolName)?.dependsOn === 'page';
}

function admissionRun(s: RunState): AdmissionRun {
  return {
    byName: s.tools.byName,
    posture: s.posture,
    toolCalls: s.totalToolCalls,
    maxPromptTokens: s.limits.maxPromptTokens,
    canDelegate: s.can.delegate,
    research: s.steering,
    toolAdmit: (tool, args) => tool.admit?.(args, buildToolContext(s)),
  };
}

async function admitToolCall(
  s: RunState,
  toolCall: ChatCompletionMessageToolCall,
): Promise<AdmitResult> {
  const verdict: Verdict = s.admission.admit(toolCall, admissionRun(s));
  switch (verdict.kind) {
    case 'run':
      s.totalToolCalls += 1;
      return {
        kind: 'ready',
        call: {
          toolCall,
          toolName: verdict.toolName,
          tool: verdict.tool,
          args: verdict.args,
        },
      };
    case 'answer':
      if (verdict.gated) {
        traceStep(s, {
          type: 'research_gate',
          toolName: verdict.gated.toolName,
          idleTokens: verdict.gated.idleTokens,
        });
      }
      await s.record.refuse(toolCall, verdict.text);
      if (verdict.decision) {
        tracePolicyDecision(
          s,
          verdict.decision.kind,
          verdict.decision.ids,
          verdict.decision.reason,
          verdict.decision.inputs,
        );
      }
      return { kind: 'filled' };
    case 'halt':
      if (verdict.refusal !== undefined)
        await s.record.refuse(toolCall, verdict.refusal);
      noteLimit(s, verdict.limit);
      return { kind: 'halt', reason: verdict.reason, toolCall };
  }
}

async function finishHalt(
  s: RunState,
  halt: Extract<AdmitResult, { kind: 'halt' }>,
  fromIndex: number,
  toolCalls: ChatCompletionMessageToolCall[],
): Promise<CoreResult> {
  const triggerAnswered = s.record.isAnswered(halt.toolCall.id);
  if (halt.reason === 'repeat') {
    if (!triggerAnswered) await s.record.refuse(halt.toolCall, REPEAT_BLOCKED);
    await s.record.skip(toolCalls.slice(fromIndex + 1), SKIP_LIMIT_REACHED);
  } else if (triggerAnswered) {
    await s.record.skip(toolCalls.slice(fromIndex + 1), SKIP_LIMIT_REACHED);
  } else {
    await s.record.skip(toolCalls.slice(fromIndex), SKIP_LIMIT_REACHED);
  }
  return completeAfterLimit(s);
}

function startCall(s: RunState, call: ReadyToolCall): void {
  traceStep(s, {
    type: 'tool_start',
    toolName: call.toolName,
    toolCallId: call.toolCall.id,
    stage: toolStage(call.tool),
    args: call.args,
  });
  s.record.start(
    call.toolCall.id,
    call.toolName,
    toolArgsPreview(call.tool, call.args),
  );
}

function runTool(s: RunState, call: ReadyToolCall): Promise<string> {
  const ownsTimeout =
    call.tool.ownsTimeout === true || call.tool.risk === 'exec';
  return withTimeout(
    call.tool.execute(call.args, buildToolContext(s, call.toolCall.id)),
    ownsTimeout ? 0 : s.limits.toolTimeoutMs,
    s.signal,
  );
}

async function settleReturned(
  s: RunState,
  call: ReadyToolCall,
  returned: string,
  resultChars: number,
  durationMs: number,
): Promise<'ok' | 'halted'> {
  const { toolCall, toolName, tool, args } = call;
  const classified = tool.classify?.(returned);
  const page = isPageCall(s, call)
    ? s.page.settle({
        toolCallId: toolCall.id,
        toolName,
        args,
        waits: s.traitsOf(toolName)?.waits === true,
        observe: s.traitsOf(toolName)?.observe === true,
      })
    : null;
  const result =
    page?.verdict === 'note'
      ? `${returned}\n\n(note) Nothing new after ${page.tries} tries of this call. Do something else, or tell the user what blocks you.`
      : returned;
  traceStep(s, {
    type: 'tool_complete',
    toolName,
    toolCallId: toolCall.id,
    durationMs,
    resultPreview: preview(result),
    resultChars,
    ...(classified ? { outcome: classified.outcome } : {}),
    ...(classified?.exitCode !== undefined
      ? { exitCode: classified.exitCode }
      : {}),
    ...(page?.newPage ? { newPage: true as const } : {}),
  });
  await s.record.complete(
    toolCall.id,
    toolName,
    result,
    durationMs,
    preview(result, RESULT_PREVIEW_MAX),
    {
      outcome: classified?.outcome === 'error' ? 'error' : 'ok',
      ...s.attachments.take(toolCall.id),
    },
  );
  if (s.flags.windowGuard) {
    await guardResultWindow(s, {
      toolCallId: toolCall.id,
      name: toolName,
      rawArgs: toolCall.type === 'function' ? toolCall.function.arguments : '',
      content: result,
    });
  }
  if (page) {
    if (classified?.outcome !== 'error') raiseForBrowser(s);
    return judgePage(s, toolName, page);
  }
  return judgeOutcome(s, call, result);
}

/** A browser call that brings no new page is counted; too many end the run. */
function judgePage(
  s: RunState,
  toolName: string,
  page: ReturnType<RunState['page']['settle']>,
): 'ok' | 'halted' {
  if (page.verdict === 'run') return 'ok';
  tracePolicyDecision(
    s,
    'guard',
    [`page_repeat_${page.verdict}:${toolName}`],
    'the same browser call with no new page since',
    { tries: page.tries, ...page.inputs },
  );
  if (page.verdict !== 'stop') return 'ok';
  noteLimit(
    s,
    limitMessage(
      'limit.outcome',
      `browser: the same call ${page.tries} times with no new page: ${toolName}`,
    ),
  );
  return 'halted';
}

/** Any other call: the same outcome again earns advice, then ends the run. */
function judgeOutcome(
  s: RunState,
  { toolName, tool, args }: ReadyToolCall,
  result: string,
): 'ok' | 'halted' {
  const changed = changeSucceeded(s, toolName, result);
  if (changed || s.traitsOf(toolName)?.effect === 'command') {
    s.page.workspaceChanged();
  }
  const settled = s.admission.settled({
    toolName,
    tool,
    args,
    result,
    changed,
  });
  const advice = settled.nearStuck ? advisorNote(s) : null;
  if (advice !== null) pushHarnessNote(s, advice);
  if (settled.halt !== null) {
    noteLimit(s, settled.halt);
    return 'halted';
  }
  return 'ok';
}

/** Whether a call of this tool can change something outside the run. */
function canAct(tool: Tool): boolean {
  const { risk } = tool;
  if (risk) return risk === 'write' || risk === 'exec' || risk === 'external';
  const stage = toolStage(tool);
  return stage === 'mutate' || stage === 'exec' || stage === 'subagent';
}

/**
 * The run was cancelled. A call that was at work and can act may have done
 * so: its row says that nobody knows. The others never ran, or only read.
 */
async function settleCancelled(
  s: RunState,
  running: ReadyToolCall[],
  waiting: ChatCompletionMessageToolCall[],
): Promise<void> {
  for (const { toolCall, tool } of running) {
    if (canAct(tool) && s.record.isAtWork(toolCall.id))
      await s.record.lose(
        toolCall,
        'the run was cancelled while this call was running',
      );
  }
  await s.record.skip(
    [...running.map((call) => call.toolCall), ...waiting],
    'Skipped: run cancelled.',
  );
}

async function settleThrown(
  s: RunState,
  call: ReadyToolCall,
  error: unknown,
): Promise<void> {
  if (isPageCall(s, call)) s.page.threw();
  s.attachments.drop(call.toolCall.id);
  const errorMessage = errorText(error);
  const unknown = error instanceof ToolTimeout && canAct(call.tool);
  traceStep(s, {
    type: 'tool_error',
    toolName: call.toolName,
    toolCallId: call.toolCall.id,
    error: errorMessage,
    ...(unknown ? { unknown: true as const } : {}),
  });
  if (unknown) await s.record.lose(call.toolCall, errorMessage);
  else await s.record.fail(call.toolCall.id, errorMessage);
}

async function invokeReadyCall(
  s: RunState,
  call: ReadyToolCall,
): Promise<{ result: string; resultChars: number; durationMs: number }> {
  const started = Date.now();
  const raw = await runTool(s, call);
  return {
    result: shapeToolResult(
      s,
      {
        toolCallId: call.toolCall.id,
        toolName: call.toolName,
        args: call.args,
      },
      raw,
    ),
    resultChars: raw.length,
    durationMs: Date.now() - started,
  };
}

async function executeReadyCall(
  s: RunState,
  call: ReadyToolCall,
  remainingOnAbort: ChatCompletionMessageToolCall[],
): Promise<BatchOutcome> {
  startCall(s, call);
  const startedAt = Date.now();
  try {
    const invoked = await invokeReadyCall(s, call);
    return await settleReturned(
      s,
      call,
      invoked.result,
      invoked.resultChars,
      invoked.durationMs,
    );
  } catch (error) {
    if (s.signal?.aborted) {
      await settleCancelled(s, [call], remainingOnAbort);
      throwIfAborted(s.signal);
    }
    if (error instanceof ChoiceSkipped) {
      await s.record.complete(
        call.toolCall.id,
        call.toolName,
        USER_SKIPPED_CHOICE,
        Date.now() - startedAt,
        preview(USER_SKIPPED_CHOICE, 200),
        { outcome: 'skipped' },
      );
      await s.record.skip(
        remainingOnAbort.slice(1),
        'Skipped: user deferred this choice.',
      );
      return 'deferred';
    }
    await settleThrown(s, call, error);
    return 'ok';
  }
}

async function runSerial(
  s: RunState,
  batch: ReadyToolCall[],
  remainingAfter: ChatCompletionMessageToolCall[] = [],
): Promise<BatchOutcome> {
  for (let i = 0; i < batch.length; i++) {
    const call = batch[i];
    if (!call) continue;
    if (s.page.turnFailed() && isPageCall(s, call)) {
      await s.record.skip([call.toolCall], PAGE_TURN_STOPPED);
      continue;
    }
    const outcome = await executeReadyCall(s, call, [
      ...batch.slice(i).map((item) => item.toolCall),
      ...remainingAfter,
    ]);
    if (outcome !== 'ok') return outcome;
  }
  return 'ok';
}

async function executeReadyBatch(
  s: RunState,
  batch: ReadyToolCall[],
  remainingAfter: ChatCompletionMessageToolCall[],
): Promise<BatchOutcome> {
  if (
    batch.length <= 1 ||
    batch.some(
      (call) => call.tool.risk === 'write' || call.tool.risk === 'exec',
    )
  ) {
    return runSerial(s, batch, remainingAfter);
  }

  for (const call of batch) startCall(s, call);

  const settled = await Promise.all(
    batch.map(async (call) => {
      try {
        const invoked = await invokeReadyCall(s, call);
        return { call, ok: true as const, ...invoked };
      } catch (error) {
        return { call, ok: false as const, error };
      }
    }),
  );

  if (s.signal?.aborted) {
    await settleCancelled(s, batch, remainingAfter);
    throwIfAborted(s.signal);
  }

  let outcomeHalted = false;
  for (const item of settled) {
    if (item.ok) {
      const outcome = await settleReturned(
        s,
        item.call,
        item.result,
        item.resultChars,
        item.durationMs,
      );
      if (outcome === 'halted') outcomeHalted = true;
    } else {
      await settleThrown(s, item.call, item.error);
    }
  }
  return outcomeHalted ? 'halted' : 'ok';
}

/**
 * Run one model turn's tool calls: admit each through the gates, run them in
 * stages, then shrink the prompt and add any steering notes. Returns the
 * run's result when this turn ends it, or null to take another model turn.
 */
export async function runToolTurn(
  s: RunState,
  turn: ModelTurn,
): Promise<CoreResult | null> {
  const ready: ReadyToolCall[] = [];
  let halt: Extract<AdmitResult, { kind: 'halt' }> | null = null;
  let haltIndex = 0;
  s.steering.startTurn();
  for (let index = 0; index < turn.toolCalls.length; index++) {
    if (s.signal?.aborted) {
      await s.record.skip(
        turn.toolCalls.slice(index),
        'Skipped: run cancelled.',
      );
      throwIfAborted(s.signal);
    }

    const toolCall = turn.toolCalls[index];
    if (!toolCall) continue;

    const admitted = await admitToolCall(s, toolCall);
    if (admitted.kind === 'halt') {
      halt = admitted;
      haltIndex = index;
      break;
    }
    if (admitted.kind === 'filled') continue;
    ready.push(admitted.call);
  }

  const reportOnlyLimit = s.admission.endTurn(halt !== null);
  if (reportOnlyLimit !== null) {
    noteLimit(s, reportOnlyLimit);
    return await completeAfterLimit(s);
  }

  const gatedStreak = s.steering.endTurn(halt !== null, turn.toolCalls.length);
  if (gatedStreak !== null) {
    noteLimit(
      s,
      limitMessage(
        'limit.research',
        `${gatedStreak} turns in a row only retried closed web tools`,
      ),
    );
    return await completeAfterLimit(s);
  }

  const staged: Record<ToolStage, ReadyToolCall[]> = {
    skill: [],
    read: [],
    network: [],
    subagent: [],
    exec: [],
    mutate: [],
  };
  for (const call of ready) {
    staged[toolStage(call.tool)].push(call);
  }
  const pageCalls = ready.filter((call) => isPageCall(s, call));
  s.page.startTurn(
    pageCalls.length,
    pageCalls.filter((call) => s.traitsOf(call.toolName)?.observe !== true)
      .length,
  );
  s.serialReads.startTurn(
    turn.toolCalls.length === 1 &&
      ready.length === 1 &&
      staged.read.length === 1,
  );

  let batchOutcome: BatchOutcome = 'ok';
  for (const stageBatch of [staged.skill, staged.read] as const) {
    batchOutcome = await executeReadyBatch(s, stageBatch, []);
    if (batchOutcome !== 'ok') break;
  }
  if (batchOutcome === 'ok') {
    for (const stageBatch of [
      staged.network,
      staged.exec,
      staged.mutate,
    ] as const) {
      batchOutcome = await runSerial(s, stageBatch);
      if (batchOutcome !== 'ok') break;
    }
  }
  if (batchOutcome === 'ok') {
    batchOutcome = await executeReadyBatch(s, staged.subagent, []);
  }
  if (batchOutcome === 'deferred') {
    await s.record.skip(turn.toolCalls, 'Skipped: user deferred this choice.');
    return await completeAfterDeferredChoice(s);
  }
  if (batchOutcome === 'halted') {
    const skipDetail = s.lastLimitReason?.startsWith('limit.outcome:')
      ? limitMessage('limit.outcome', 'Skipped: tool call limit reached.')
      : SKIP_LIMIT_REACHED;
    await s.record.skip(turn.toolCalls, skipDetail);
    return await completeAfterLimit(s);
  }
  if (halt) {
    return await finishHalt(s, halt, haltIndex, turn.toolCalls);
  }
  if (s.stopContent !== undefined) {
    return await finishRequestedStop(s, s.stopContent, turn.usage);
  }

  s.attachments.showImages(s.prompt);
  await manageResidency(s);
  for (const note of [progressNote(s), budgetNote(s)]) {
    if (note !== null) pushHarnessNote(s, note);
  }
  emitTurnCompleted(s, s.iterations, turn.usage);
  return null;
}
