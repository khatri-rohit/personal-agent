/** The one owner of a model call: request row, retry once, usage charge, response row. */
import { randomUUID } from 'node:crypto';
import type { ChatCompletionMessageParam } from 'openai/resources/chat/completions';

import type { ModelTurn } from '../model/types';
import { errorText } from '../shared/text';
import type { ToolRegistry } from '../tools/types';
import { callModelWithRetry, transientUnlessCapacity } from './model-retry';
import type { RunState } from './run-state';
import { throwIfAborted } from './timeout';
import { preview } from './tool-call-record';
import { tracePolicyDecision, traceStep } from './trace-step';
import type { ModelCallOverrides } from './types';

/** The streamed reply: deltas and started events name this assistant message; a retry starts a fresh one. */
export type StreamMessage = {
  id: string;
  restarted: (id: string) => void;
};

/** Tell the UI a reply is coming, and name it. */
export function openStream(s: RunState): StreamMessage {
  const started = (messageId: string) =>
    s.emit?.({ type: 'assistant.started', runId: s.runId, messageId });
  const id = randomUUID();
  started(id);
  return { id, restarted: started };
}

/** The three call sites; a retry reads as "<what> failed, retried once: <error>" in the policy trace. */
export type ModelCallWhat =
  'model call' | 'final call' | 'hard-cap summary call';

export type ModelCallRequest = {
  messages: ChatCompletionMessageParam[];
  tools: ToolRegistry;
  /** The prompt-token estimate the caller already computed; traced on the request row. */
  estimatedPrompt: number;
  what: ModelCallWhat;
  /** The tools-off final answer or the hard-cap summary: both rows carry `final: true`, never tool calls. */
  final?: true;
  /** The effort the request row reports (the routed wire, not the override). */
  reasoningEffort?: string;
  /** Sent to the model as its effort override (the escalation rung). */
  override?: ModelCallOverrides;
  /** Present when the reply streams to the UI. */
  stream?: StreamMessage;
  /** The main turn: a cancel that landed during the call stops the run before the reply is billed or traced. */
  stopIfAborted?: true;
  /** The hard-cap summary: rows keep only what the eval reads, and nothing is recorded. */
  internal?: true;
};

/**
 * One owner for the model-call protocol (main turn, final answer, hard-cap
 * summary): the retry rule, the two trace rows and the usage charge cannot
 * drift apart per call site.
 */
export async function callModel(
  s: RunState,
  request: ModelCallRequest,
): Promise<{ turn: ModelTurn; durationMs: number }> {
  const { messages, tools, estimatedPrompt, internal, stream } = request;
  // The final answer and the hard-cap summary are both tools-off finals: both rows say `final`.
  const isFinal = request.final === true || internal === true;
  traceStep(s, {
    type: 'llm_request',
    estimatedPromptTokens: estimatedPrompt,
    ...(request.reasoningEffort !== undefined
      ? { reasoningEffort: request.reasoningEffort }
      : {}),
    ...(isFinal ? { final: true as const } : {}),
    ...(s.recorder && !internal
      ? { input: s.recorder.input(messages, tools) }
      : {}),
  });
  const onTextDelta = stream
    ? (delta: string) =>
        s.emit?.({
          type: 'assistant.delta',
          runId: s.runId,
          messageId: stream.id,
          delta,
        })
    : undefined;
  const startedAt = Date.now();
  const turn = await callModelWithRetry(
    () =>
      s.modelCall(
        s.config.model,
        messages,
        tools,
        onTextDelta,
        s.signal,
        request.override,
      ),
    {
      ...(s.signal ? { signal: s.signal } : {}),
      retryable: transientUnlessCapacity(s.config.capacity),
      onRetry: (error) => {
        tracePolicyDecision(
          s,
          'guard',
          ['model_retry'],
          `${request.what} failed, retried once: ${errorText(error)}`,
        );
        if (!stream) return;
        stream.id = randomUUID();
        stream.restarted(stream.id);
      },
    },
  );
  if (request.stopIfAborted) throwIfAborted(s.signal);
  const durationMs = Date.now() - startedAt;
  const usageEstimated = s.budget.chargeOwn(
    turn.usage,
    estimatedPrompt,
    turn.content,
  );
  const head = {
    type: 'llm_response' as const,
    runId: s.runId,
    iteration: s.iterations,
    finishReason: turn.finishReason,
    hasToolCalls: isFinal ? false : Boolean(turn.toolCalls.length),
  };
  s.trace(
    internal
      ? {
          ...head,
          durationMs,
          ...(turn.usage ? { usage: turn.usage } : {}),
          ...(usageEstimated ? { usageEstimated } : {}),
          final: true as const,
        }
      : {
          ...head,
          contentPreview: turn.content ? preview(turn.content) : undefined,
          ...(turn.usage ? { usage: turn.usage } : {}),
          ...(turn.providerUsage ? { providerUsage: turn.providerUsage } : {}),
          durationMs,
          ...(usageEstimated ? { usageEstimated } : {}),
          ...(isFinal ? { final: true as const } : {}),
          ...(s.recorder ? { output: s.recorder.output(turn) } : {}),
        },
  );
  return { turn, durationMs };
}
