/** What sub-agents need from the host: child threads, their storage, and per-model settings. */
import type { ChatCompletionMessageParam } from 'openai/resources/chat/completions';

import type {
  ContextBudget,
  LedgerAppendMeta,
  LedgerRecord,
  ModelRole,
  ThreadLastRun,
  TraceEvent,
} from '@agent/agent-models';

import type { SubagentProfile } from '../agents/types';
import type { ModelCallFn, SubagentParent } from '../loop/types';

export type SubagentHost = {
  createThread(input: {
    title: string;
    model: string;
    workspaceRoot?: string;
    parentThreadId: string;
    parentRunId: string;
    profile: string;
  }): Promise<{ id: string }>;
  childInfo(
    threadId: string,
  ): { parentThreadId?: string; profile?: string } | undefined;
  loadMessages(threadId: string): Promise<ChatCompletionMessageParam[]>;
  append(input: {
    threadId: string;
    runId: string;
    record: LedgerRecord;
    meta?: LedgerAppendMeta;
  }): Promise<void>;
  putBlob(threadId: string, text: string): Promise<string>;
  readBlob(
    threadId: string,
    sha256: string,
    offset?: number,
    length?: number,
  ): Promise<string>;
  writeLastRun(threadId: string, lastRun: ThreadLastRun): Promise<void>;
  modelFor(role: ModelRole, parentModel: string): string;
  modelCall(
    model: string,
    thinking: SubagentProfile['thinking'],
  ): Promise<ModelCallFn>;
  contextBudget(model: string): Promise<ContextBudget>;
  agentsMd(workspaceRoot: string): Promise<string>;
  trace(threadId: string): ((event: TraceEvent) => void) | undefined;
};

/** A delegation decision, on the parent's trace. */
export function traceDelegation(
  parent: SubagentParent,
  id: string,
  reason: string,
  inputs: Extract<TraceEvent, { type: 'policy_decision' }>['inputs'],
): void {
  parent.trace?.({
    type: 'policy_decision',
    runId: parent.runId,
    iteration: parent.iteration?.() ?? 0,
    kind: 'delegation',
    ids: [id],
    reason,
    inputs,
  });
}
