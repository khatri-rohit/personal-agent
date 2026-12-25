/**
 * One run, step by step: make the prompt fit (window-guard), pick the effort
 * (effort-control), call the model (call-model), then either run its tool
 * calls (turn-tools) and shrink the prompt (residency-pass, hard-cap), or
 * settle its answer (turn-finish). `RunState` is what the phases share.
 */
import { randomUUID } from 'node:crypto';
import type {
  ChatCompletionMessageParam,
  ChatCompletionMessageToolCall,
} from 'openai/resources/chat/completions';

import {
  errorText, emptyRunUsage,
  isOpenCode,
  limitMessage,
  type RunUsage,
  type TraceEvent,
} from '@agent/agent-models';

import { refreshContextReport } from '../context/context-report';
import { consoleTrace } from '../events/trace';
import { keptReasoning } from '../model/reasoning';
import { inferTaskShape, TaskStateTracker } from '../state/task-state';
import { traitsResolver } from '../tools/traits';
import type { ToolRegistry } from '../tools/types';
import { callModel, openStream } from './call-model';
import { traceContextShape } from './context-shape';
import { enforceHardCap } from './hard-cap';
import { promptTokens } from './reshape';
import {
  appendDurable,
  createRunState,
  noteLimit,
  type CoreResult,
  type LoopConfig,
  type RunState,
} from './run-state';
import { withStateCard } from './state-card';
import { throwIfAborted } from './timeout';
import { traceStep } from './trace-step';
import {
  completeAfterLimit,
  finishContextFull,
  finishPaused,
  settleFinalAnswer,
} from './turn-finish';
import { runToolTurn } from './turn-tools';
import type { ModelCallFn, RunLoopConfig, RunLoopResult } from './types';
import { enforceWindow } from './window-guard';

export async function runLoop(
  modelCall: ModelCallFn,
  messages: ChatCompletionMessageParam[],
  tools: ToolRegistry,
  config: RunLoopConfig,
): Promise<RunLoopResult> {
  const runId = config.runId ?? randomUUID();
  const sink = config.trace ?? ((event: TraceEvent) => consoleTrace(event));
  const task = new TaskStateTracker(
    traitsResolver((name) => tools.byName.get(name)?.traits),
  );
  if (config.proof) task.setProof(config.proof);
  if (config.carriedCheck) task.carry(config.carriedCheck);
  let recorded = { findings: 0, gaps: 0 };
  const trace = (event: TraceEvent): void => {
    sink(event);
    const change = task.apply(event);
    if (change)
      sink({ type: 'task_phase', runId, iteration: task.iteration, ...change });
    if (
      config.onTaskRecord &&
      (event.type === 'tool_complete' || event.type === 'child_findings')
    ) {
      const now = { findings: task.findingCount, gaps: task.childGapCount };
      if (now.findings !== recorded.findings || now.gaps !== recorded.gaps) {
        recorded = now;
        try {
          config.onTaskRecord(task.snapshot());
        } catch (error) {
          console.error(
            '[loop] onTaskRecord failed:',
            error instanceof Error ? error.message : error,
          );
        }
      }
    }
  };
  const usage = emptyRunUsage();
  const startedAt = Date.now();
  const result = await runLoopCore(
    modelCall,
    messages,
    tools,
    {
      ...config,
      runId,
      trace,
      task,
    },
    usage,
    startedAt,
  );
  await reportSystem1(config, runId, trace);
  const finalTask = task.snapshot();
  sink({ type: 'task_state', runId, state: finalTask });
  trace({
    type: 'run_finish',
    runId,
    iterations: result.iterations,
    toolCalls: result.toolCalls,
    status: result.status,
    ...(result.limitReason ? { limitReason: result.limitReason } : {}),
    usage,
    durationMs: Date.now() - startedAt,
    ...(config.signal?.aborted ? { cancelled: true as const } : {}),
  });
  return {
    ...result,
    task: finalTask,
    usage,
    ...(config.contextReport
      ? {
          contextReport: refreshContextReport(
            config.contextReport,
            messages,
            tools,
          ),
        }
      : {}),
  };
}

async function reportSystem1(
  config: RunLoopConfig,
  runId: string,
  trace: (event: TraceEvent) => void,
): Promise<void> {
  const system1 = config.system1;
  if (!system1) return;
  try {
    await system1.settle();
    const report = system1.report();
    if (!report) return;
    trace({ type: 'system1_report', runId, report });
    if (report.fallbacks.length > 0 && (config.depth ?? 0) === 0) {
      config.emit?.({ type: 'system1.report', runId, report });
    }
  } catch (error) {
    console.error(
      '[system1] report failed:',
      error instanceof Error ? error.message : error,
    );
  }
}

async function runLoopCore(
  modelCall: ModelCallFn,
  messages: ChatCompletionMessageParam[],
  tools: ToolRegistry,
  config: LoopConfig,
  usage: RunUsage,
  runStartedAt: number,
): Promise<CoreResult> {
  const s = createRunState(
    modelCall,
    messages,
    tools,
    config,
    usage,
    runStartedAt,
  );
  const { runId, signal, limits, emit } = s;
  announceRun(s);

  let turnToolCalls: ChatCompletionMessageToolCall[] = [];
  try {
    while (
      limits.maxIterations === undefined ||
      s.iterations < limits.maxIterations
    ) {
      throwIfAborted(signal);
      s.iterations++;

      const estimatedPrompt = s.flags.windowGuard
        ? await enforceWindow(s)
        : promptTokens(s);
      const overBudget = s.budget.exceeded(
        s.iterations > 1 ? estimatedPrompt : 0,
      );
      if (overBudget) {
        s.iterations--;
        noteLimit(s, overBudget);
        return await completeAfterLimit(s);
      }
      const capacityPause = config.capacity?.pauseReason() ?? null;
      if (capacityPause) {
        s.iterations--;
        return finishPaused(s, capacityPause);
      }

      const { effort, override } = await s.effort.next(s);

      await observePlan(s);
      const sent = withStateCard(s, s.prompt.list, estimatedPrompt);
      s.prompt.markCached();
      traceContextShape(s, sent);

      emit?.({ type: 'turn.started', runId, iteration: s.iterations });

      const stream = openStream(s);
      const { turn, durationMs } = await callModel(s, {
        messages: sent,
        tools,
        estimatedPrompt,
        what: 'model call',
        ...(effort !== undefined ? { reasoningEffort: effort } : {}),
        ...(override !== undefined
          ? { override: { reasoningEffort: override } }
          : {}),
        stream,
        stopIfAborted: true,
      });
      const messageId = stream.id;

      if (turn.toolCalls.length > 0) {
        await appendDurable(
          s,
          {
            role: 'assistant',
            content: turn.content || null,
            tool_calls: turn.toolCalls,
            ...keptReasoning(turn),
          },
          { durationMs, messageId },
        );
        turnToolCalls = turn.toolCalls;

        emit?.({
          type: 'assistant.completed',
          runId,
          messageId,
          content: turn.content,
          durationMs,
        });

        const ended = await runToolTurn(s, turn);
        if (ended) return ended;
        const overCap = await enforceHardCap(s);
        if (overCap) return finishContextFull(s, overCap);
        continue;
      }

      const settled = await settleFinalAnswer(s, turn, messageId, durationMs);
      if (settled) return settled;
    }

    noteLimit(
      s,
      limitMessage(
        'limit.iterations',
        `max iterations exceeded (${limits.maxIterations})`,
      ),
    );

    return await completeAfterLimit(s);
  } catch (error) {
    const message = errorText(error);
    const capacityReason = signal?.aborted
      ? null
      : (config.capacity?.limitReasonFor(error) ?? null);

    if (turnToolCalls.length > 0) {
      try {
        await s.record.skip(
          turnToolCalls,
          capacityReason
            ? 'Skipped: account usage limit reached.'
            : 'Skipped: run errored.',
        );
      } catch {}
    }
    if (capacityReason) return finishPaused(s, capacityReason);

    traceStep(s, {
      type: 'tool_error',
      toolName: 'agent',
      error: message,
    });
    emit?.({ type: 'run.error', runId, error: message });

    return {
      runId,
      content: `Agent error: ${message}`,
      iterations: s.iterations,
      toolCalls: s.totalToolCalls,
      status: 'error',
    };
  }
}

async function observePlan(s: RunState): Promise<void> {
  const { evidence, workingSet } = s.task.snapshot();
  await s.plan.observe({
    step: s.iterations,
    edits: evidence.edits,
    editedFiles: workingSet.filter((entry) => entry.edits > 0).length,
  });
}

function announceRun(s: RunState): void {
  const { config, runId, threadId, limits } = s;
  s.trace({
    type: 'run_start',
    runId,
    model: config.model,
    ...(config.provider && isOpenCode(config.provider) ? { provider: config.provider } : {}),
    threadId,
    ...(config.parentRunId ? { parentRunId: config.parentRunId } : {}),
    depth: config.depth ?? 0,
    mode: config.mode,
    posture: s.posture,
    windowTokens: s.contextBudget.windowTokens,
    flags: s.flags,
    ...(config.harnessVersion ? { harnessVersion: config.harnessVersion } : {}),
    taskShape: inferTaskShape(config.mode === 'workspace', s.posture),
    ...(config.modelSettings ? { modelSettings: config.modelSettings } : {}),
    ...(config.contextReport?.windowSource
      ? { windowSource: config.contextReport.windowSource }
      : {}),
    ...(config.contextReport
      ? {
          occupiedTokens: config.contextReport.occupiedTokens,
          layers: config.contextReport.layers,
        }
      : {}),
  });
  s.emit?.({
    type: 'run.started',
    runId,
    threadId,
    mode: config.mode,
    posture: s.posture,
    model: config.model,
    ...(config.estimatedPromptTokens !== undefined
      ? { estimatedPromptTokens: config.estimatedPromptTokens }
      : {}),
    ...(config.contextReport ? { contextReport: config.contextReport } : {}),
    ...(config.modelSettings ? { modelSettings: config.modelSettings } : {}),
    ...(limits.maxPromptTokens !== undefined
      ? { maxPromptTokens: limits.maxPromptTokens }
      : {}),
    startedAt: new Date(s.runStartedAt).toISOString(),
  });
}
