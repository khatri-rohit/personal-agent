/**
 * Server streaming protocol (SSE): monotonic `seq`, provider-agnostic shapes.
 * Assistant turns end with `assistant.completed`; tool payloads are previews only.
 */
import type { ApprovalAction, ApprovalKind, ApprovalOption } from './approval.js';
import type { ToolArtifact } from './artifact.js';
import type { ChoiceOption } from './choice.js';
import type { ContextReport } from './context.js';
import type { MemoryTarget } from './memory.js';
import type { ResolvedModelSettings } from './model-settings.js';
import type { ThreadPlan } from './plan.js';
import type { RunPosture, RunUsage, TokenUsage } from './run.js';
import type { SubagentStatus } from './subagent.js';
import type { System1RunReport } from './system1.js';
import type { ToolOutcome } from './tool-outcome.js';

export type AgentEvent =
  | RunStarted
  | TurnStarted
  | AssistantStarted
  | AssistantDelta
  | AssistantCompleted
  | ToolStarted
  | ToolCompleted
  | ToolFailed
  | ChoiceRequested
  | ChoiceResolved
  | ApprovalRequested
  | ApprovalResolved
  | MemoryUpdated
  | PlanUpdated
  | ContextCompacting
  | ContextCompacted
  | TurnCompleted
  | RunCompleted
  | RunSettled
  | RunError
  | LimitHit
  | SubrunStarted
  | SubrunProgress
  | SubrunSettled
  | System1Report;

export interface RunStarted {
  seq: number;
  type: 'run.started';
  runId: string;
  threadId: string;
  mode: string;
  model: string;
  posture: RunPosture;
  estimatedPromptTokens?: number;
  contextReport?: ContextReport;
  maxPromptTokens?: number;
  startedAt?: string;
  modelSettings?: ResolvedModelSettings;
}

export interface TurnStarted {
  seq: number;
  type: 'turn.started';
  runId: string;
  iteration: number;
}

export interface AssistantStarted {
  seq: number;
  type: 'assistant.started';
  runId: string;
  messageId: string;
}

export interface AssistantDelta {
  seq: number;
  type: 'assistant.delta';
  runId: string;
  messageId: string;
  delta: string;
}

export interface AssistantCompleted {
  seq: number;
  type: 'assistant.completed';
  runId: string;
  messageId: string;
  content: string;
  durationMs?: number;
}

export interface ToolStarted {
  seq: number;
  type: 'tool.started';
  runId: string;
  toolCallId: string;
  toolName: string;
  argsPreview: unknown;
}

export interface ToolCompleted {
  seq: number;
  type: 'tool.completed';
  runId: string;
  toolCallId: string;
  toolName: string;
  durationMs: number;
  resultPreview: unknown;
  outcome: Exclude<ToolOutcome, 'failed'>;
  artifacts?: ToolArtifact[];
}

export interface ToolFailed {
  seq: number;
  type: 'tool.failed';
  runId: string;
  toolCallId: string;
  error: string;
}

export interface TurnCompleted {
  seq: number;
  type: 'turn.completed';
  runId: string;
  iteration: number;
  usage?: TokenUsage;
  contextReport?: ContextReport;
  runUsage?: RunUsage;
  maxPromptTokens?: number;
}

export interface RunCompleted {
  seq: number;
  type: 'run.completed';
  runId: string;
  iterations: number;
  toolCalls: number;
  incomplete?: boolean;
  limitReason?: string;
  usage?: RunUsage;
}

export interface RunError {
  seq: number;
  type: 'run.error';
  runId: string;
  error: string;
  cancelled?: true;
}

export interface LimitHit {
  seq: number;
  type: 'limit.hit';
  runId: string;
  reason: string;
}

export interface ChoiceRequested {
  seq: number;
  type: 'choice.requested';
  runId: string;
  choiceId: string;
  question: string;
  options: ChoiceOption[];
}

export interface ChoiceResolved {
  seq: number;
  type: 'choice.resolved';
  runId: string;
  choiceId: string;
  skipped: boolean;
  optionIds?: string[];
  text?: string;
}

export interface ApprovalRequested {
  seq: number;
  type: 'approval.requested';
  runId: string;
  approvalId: string;
  command: string;
  kind: ApprovalKind;
  matchedRule?: string[];
  options: ApprovalOption[];
}

export interface ApprovalResolved {
  seq: number;
  type: 'approval.resolved';
  runId: string;
  approvalId: string;
  action: ApprovalAction;
}

export interface MemoryUpdated {
  seq: number;
  type: 'memory.updated';
  runId: string;
  opId: string;
  target: MemoryTarget;
  action: 'add' | 'patch' | 'remove' | 'revert';
}

export interface PlanUpdated {
  seq: number;
  type: 'plan.updated';
  runId: string;
  threadId: string;
  plan: ThreadPlan;
}

export interface ContextCompacting {
  seq: number;
  type: 'context.compacting';
  runId: string;
  threadId: string;
}

export interface ContextCompacted {
  seq: number;
  type: 'context.compacted';
  runId: string;
  threadId: string;
  throughSeq: number;
  brief: string;
  summary: string;
  createdAt: string;
}

export interface RunSettled {
  seq: number;
  type: 'run.settled';
  runId: string;
  incomplete?: boolean;
  cancelled?: true;
}

export interface SubrunStarted {
  seq: number;
  type: 'subrun.started';
  runId: string;
  subRunId: string;
  parentRunId: string;
  subThreadId: string;
  profile: string;
  model: string;
  task: string;
}

export interface SubrunProgress {
  seq: number;
  type: 'subrun.progress';
  runId: string;
  subRunId: string;
  toolCalls: number;
  lastTool?: string;
}

export interface SubrunSettled {
  seq: number;
  type: 'subrun.settled';
  runId: string;
  subRunId: string;
  parentRunId: string;
  subThreadId: string;
  status: SubagentStatus;
  iterations: number;
  toolCalls: number;
  summary: string;
  limitReason?: string;
  usage?: RunUsage;
}

export interface System1Report {
  seq: number;
  type: 'system1.report';
  runId: string;
  report: System1RunReport;
}

export type AgentEventType = AgentEvent['type'];

export type AgentEventWithoutSeq = AgentEvent extends infer E
  ? E extends { seq: number }
    ? Omit<E, 'seq'>
    : E
  : never;
