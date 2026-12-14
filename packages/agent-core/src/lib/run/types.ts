/**
 * RunManager surface types (hooks, claim results, start options).
 */

import type { ChatCompletionMessageParam } from 'openai/resources/chat/completions';

import type { ApprovalRequest, RunOutcome } from '@agent/agent-models';

import type { ModelCallFn, RunLoopConfig, RunLoopResult } from '../loop/types';
import type { SkillRoot } from '../tools/skills/catalog';
import type { ToolRegistry } from '../tools/types';

export type ResolveChoiceResult = 'ok' | 'not_found' | 'invalid';

export type ResolveApprovalResult =
  | { ok: true; request: ApprovalRequest; threadId: string }
  | 'not_found'
  | 'invalid';

export type CancelResult = 'cancelled' | 'finishing' | 'not_found';

export type RunEnd = { result: RunLoopResult; outcome: RunOutcome };

export type RunClaim = {
  runId: string;
  ready: Promise<boolean>;
  start(opts: StartRunOptions, hooks?: RunHooks): void;
  release(): void;
};

export type ClaimResult =
  { ok: true; claim: RunClaim } | { ok: false; activeRunId: string };

export type StartRunOptions = Omit<
  RunLoopConfig,
  'runId' | 'threadId' | 'signal' | 'emit' | 'offerChoice' | 'requestApproval'
> & {
  messages: ChatCompletionMessageParam[];
  tools: ToolRegistry;
  modelCall: ModelCallFn;
  skillRoots?: SkillRoot[];
  approvals?: boolean;
};

export type RunHooks = {
  onFinished?: (
    result: RunLoopResult,
    outcome: RunOutcome,
  ) => void | Promise<void>;
  parentSignal?: AbortSignal;
  retainMs?: number;
};
