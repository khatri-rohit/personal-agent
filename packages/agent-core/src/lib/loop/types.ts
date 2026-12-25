/** Loop-facing config types: runLoop inputs, results, and host seams. */
import type { ChatCompletionMessageParam } from 'openai/resources/chat/completions';

import type {
  AgentEventWithoutSeq,
  ApprovalRequest,
  ApprovalResult,
  ApprovalRule,
  BrowserPort,
  CarriedCheck,
  ChoiceRequest,
  ChoiceResult,
  ContextBudget,
  ContextReport,
  HarnessFlags,
  HarnessVersion,
  LedgerAppendMeta,
  LedgerRecord,
  SideCallSettings,
  ModelPrice,
  ProviderId,
  RunPosture,
  RunUsage,
  SubagentSpec,
  SubagentResult,
  TaskStateSnapshot,
  ThreadPlan,
  ToolArtifact,
  ToolOrigin,
  TraceEvent,
  WebTrust,
} from '@agent/agent-models';
import type { ModelTurn } from '../model/types';
import type { EffortPolicy } from '../model/effort-ladder';
import type { System1Port } from '../system1/port';
import type { ToolRegistry } from '../tools/types';
import type { ProofCatalog } from '../state/discover-proof-commands';
import type { AgentLimits } from './limits';

type RunLoopStatus = 'completed' | 'error' | 'incomplete';

export type ModelCallOverrides = {
  reasoningEffort?: string;
};

export type ModelCallFn = (
  model: string,
  messages: ChatCompletionMessageParam[],
  tools: ToolRegistry,
  onTextDelta?: (delta: string) => void,
  signal?: AbortSignal,
  overrides?: ModelCallOverrides,
) => Promise<ModelTurn>;

export type CapacityGate = {
  pauseReason(): string | null;
  conserve(): boolean;
  limitReasonFor(error: unknown): string | null;
};

export type RunLoopConfig = {
  runId?: string;
  threadId?: string;
  model: string;
  provider?: ProviderId;
  /** What the provider charges for the model; without it, Ollama's price of that name. */
  price?: ModelPrice;
  mode: string;
  posture?: RunPosture;
  limits?: Partial<AgentLimits>;
  browserLimits?: Partial<AgentLimits>;
  supportsVision?: boolean;
  saveImage?: (dataUrl: string) => Promise<ToolArtifact | null>;
  estimatedPromptTokens?: number;
  contextReport?: ContextReport;
  signal?: AbortSignal;
  origin?: ToolOrigin;
  workspaceRoot?: string;
  putBlob?: (text: string) => Promise<string>;
  recordCalls?: boolean;
  readBlob?: (
    sha256: string,
    offset?: number,
    length?: number,
  ) => Promise<string>;
  offerChoice?: (request: ChoiceRequest) => Promise<ChoiceResult>;
  requestApproval?: (request: ApprovalRequest) => Promise<ApprovalResult>;
  approvalRules?: () => readonly ApprovalRule[];
  trace?: (event: TraceEvent) => void;
  emit?: (event: AgentEventWithoutSeq) => void;
  onMessage?: (
    record: LedgerRecord,
    meta?: LedgerAppendMeta,
  ) => void | Promise<void>;
  /** The thread's plan as it is now. Absent when the run has no plan tools. */
  readPlan?: () => Promise<ThreadPlan>;
  onTaskRecord?: (task: TaskStateSnapshot) => void;
  contextBudget?: ContextBudget;
  flags?: HarnessFlags;
  proof?: ProofCatalog;
  /** What the runs before this one left unproven; absent when the last one finished. */
  carriedCheck?: CarriedCheck;
  harnessVersion?: HarnessVersion;
  modelSettings?: SideCallSettings;
  subagents?: SubagentSpawner;
  depth?: number;
  parentRunId?: string;
  pinnedSkills?: string[];
  capacity?: CapacityGate;
  system1?: System1Port;
  effortPolicy?: EffortPolicy;
  webTrust?: WebTrust;
  browser?: BrowserPort;
};

export type SubagentParent = {
  runId: string;
  threadId: string;
  model: string;
  provider?: ProviderId;
  price?: ModelPrice;
  depth: number;
  posture: RunPosture;
  signal: AbortSignal;
  workspaceRoot?: string;
  toolNames: string[];
  contextBudget: ContextBudget;
  flags: HarnessFlags;
  remainingPromptTokens?: number;
  forkMessages: () => ChatCompletionMessageParam[];
  userRequest?: string;
  /** The part of the plan the parent took on, for a child that judges the result. */
  plan?: ThreadPlan;
  webTrust: () => WebTrust;
  emit?: (event: AgentEventWithoutSeq) => void;
  pinnedSkills?: string[];
  chargeUsage: (usage: RunUsage) => void;
  capacity?: CapacityGate;
  recordCalls?: boolean;
  trace?: (event: TraceEvent) => void;
  iteration?: () => number;
};

export type SubagentSpawner = (
  spec: SubagentSpec,
  parent: SubagentParent,
) => Promise<SubagentResult>;

export type RunLoopResult = {
  runId: string;
  content: string;
  iterations: number;
  toolCalls: number;
  status: RunLoopStatus;
  limitReason?: string;
  usage: RunUsage;
  contextReport?: ContextReport;
  task?: TaskStateSnapshot;
};
