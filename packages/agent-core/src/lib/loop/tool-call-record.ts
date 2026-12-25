/** Live tool events and exactly one durable row per tool_call_id (I1). */
import type {
  ChatCompletionMessageParam,
  ChatCompletionMessageToolCall,
} from 'openai/resources/chat/completions';

import {
  noResultText,
  type AgentEventWithoutSeq,
  type LedgerAppendMeta,
  type ToolArtifact,
  type ToolOutcome,
  type WebTrust,
} from '@agent/agent-models';

const NOTICE_PREVIEW_MAX = 200;

export function preview(value: unknown, max = 300): string {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return text.length > max ? `${text.slice(0, max)}...` : text;
}

function nameOf(toolCall: ChatCompletionMessageToolCall): string {
  return toolCall.type === 'function' ? toolCall.function.name : toolCall.type;
}

/**
 * The observable life of each tool call in one run: a `tool.started` /
 * `tool.completed` (or `tool.failed`) pair on the stream and exactly one
 * durable row carrying its outcome (I1). The live view and the ledger see
 * the same calls with the same outcomes.
 */
export class ToolCallRecord {
  private readonly started = new Set<string>();
  private readonly asking = new Set<string>();
  private readonly answered = new Set<string>();
  private readonly outcomes = new Map<string, ToolOutcome>();

  constructor(
    private readonly runId: string,
    private readonly emit: ((event: AgentEventWithoutSeq) => void) | undefined,
    private readonly append: (
      message: ChatCompletionMessageParam,
      meta?: LedgerAppendMeta,
    ) => Promise<void>,
    private readonly argsPreviewOf: (
      toolCall: ChatCompletionMessageToolCall,
    ) => string,
  ) {}

  outcomeOf(toolCallId: string): ToolOutcome | undefined {
    return this.outcomes.get(toolCallId);
  }

  isAnswered(toolCallId: string): boolean {
    return this.answered.has(toolCallId);
  }

  unanswered(
    toolCalls: ChatCompletionMessageToolCall[],
  ): ChatCompletionMessageToolCall[] {
    return toolCalls.filter((toolCall) => !this.answered.has(toolCall.id));
  }

  /**
   * The call waits for the user's answer, and has done nothing yet. When the
   * run stops first the question is never answered, and the call stays so.
   */
  async whileAsking<T>(toolCallId: string, question: Promise<T>): Promise<T> {
    this.asking.add(toolCallId);
    const answer = await question;
    this.asking.delete(toolCallId);
    return answer;
  }

  /** The tool is at work: it started, and does not wait for the user. */
  isAtWork(toolCallId: string): boolean {
    return (
      this.started.has(toolCallId) &&
      !this.asking.has(toolCallId) &&
      !this.answered.has(toolCallId)
    );
  }

  start(toolCallId: string, toolName: string, argsPreview: string): void {
    this.started.add(toolCallId);
    this.emit?.({
      type: 'tool.started',
      runId: this.runId,
      toolCallId,
      toolName,
      argsPreview,
    });
  }

  async complete(
    toolCallId: string,
    toolName: string,
    content: string,
    durationMs: number,
    resultPreview: string,
    {
      outcome = 'ok',
      webTrust,
      artifacts,
    }: {
      outcome?: Exclude<ToolOutcome, 'failed'>;
      webTrust?: WebTrust;
      artifacts?: ToolArtifact[];
    } = {},
  ): Promise<void> {
    this.emit?.({
      type: 'tool.completed',
      runId: this.runId,
      toolCallId,
      toolName,
      durationMs,
      resultPreview,
      outcome,
      ...(artifacts?.length ? { artifacts } : {}),
    });
    await this.row(toolCallId, content, outcome, webTrust, artifacts);
  }

  async fail(toolCallId: string, errorMessage: string): Promise<void> {
    this.emit?.({
      type: 'tool.failed',
      runId: this.runId,
      toolCallId,
      error: errorMessage,
    });
    await this.row(
      toolCallId,
      `Tool execution failed: ${errorMessage}`,
      'failed',
    );
  }

  /** The call was given up on while its tool was at work. */
  async lose(
    toolCall: ChatCompletionMessageToolCall,
    why: string,
  ): Promise<void> {
    await this.close(toolCall, noResultText(why), 'unknown');
  }

  async refuse(
    toolCall: ChatCompletionMessageToolCall,
    content: string,
  ): Promise<void> {
    await this.close(toolCall, content, 'refused');
  }

  async skip(
    toolCalls: ChatCompletionMessageToolCall[],
    reason: string,
  ): Promise<void> {
    for (const toolCall of toolCalls) {
      if (this.answered.has(toolCall.id)) continue;
      await this.close(toolCall, reason, 'skipped');
    }
  }

  private async close(
    toolCall: ChatCompletionMessageToolCall,
    content: string,
    outcome: 'refused' | 'skipped' | 'unknown',
  ): Promise<void> {
    const toolName = nameOf(toolCall);
    if (!this.started.has(toolCall.id)) {
      this.start(toolCall.id, toolName, this.argsPreviewOf(toolCall));
    }
    await this.complete(
      toolCall.id,
      toolName,
      content,
      0,
      preview(content, NOTICE_PREVIEW_MAX),
      { outcome },
    );
  }

  private async row(
    toolCallId: string,
    content: string,
    toolOutcome: ToolOutcome,
    webTrust?: WebTrust,
    artifacts?: ToolArtifact[],
  ): Promise<void> {
    if (this.answered.has(toolCallId)) return;
    this.answered.add(toolCallId);
    this.outcomes.set(toolCallId, toolOutcome);
    await this.append(
      { role: 'tool', tool_call_id: toolCallId, content },
      {
        toolOutcome,
        ...(webTrust ? { webTrust } : {}),
        ...(artifacts?.length ? { artifacts } : {}),
      },
    );
  }
}
