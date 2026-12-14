import type { ChatCompletionMessageParam } from 'openai/resources/chat/completions';

import type {
  AgentEventWithoutSeq,
  ApprovalRequest,
  ApprovalResult,
  ApprovalRule,
  BrowserPort,
  ChoiceRequest,
  ChoiceResult,
  ContextBudget,
  ContextReport,
  HarnessFlags,
  HarnessVersion,
  LedgerAppendMeta,
  LedgerRecord,
  ResolvedModelSettings,
  RunPosture,
  RunUsage,
  SubagentSpec,
  SubagentResult,
  TaskStateSnapshot,
  ToolArtifact,
  ToolOrigin,
  TraceEvent,
  WebTrust,
} from '@agent/agent-models';
import type { ModelTurn } from '../model/types';
import type { EffortPolicy } from '../system1/effort';
import type { System1Port } from '../system1/port';
import type { ToolRegistry } from '../tools/types';
import type { ProofCatalog } from '../context/discover-proof-commands';
import type { AgentLimits } from './limits';

/** Terminal status returned by runLoop (in-memory run summary, not persisted Run). */
export type RunLoopStatus = 'completed' | 'error' | 'incomplete';

/** Per-call changes to the options a ModelCallFn closes over. */
export type ModelCallOverrides = {
  /** Replaces the closed-over reasoning_effort for this call only. */
  reasoningEffort?: string;
};

/**
 * Transport-agnostic model invocation. The loop supplies onTextDelta so it can
 * wire assistant.delta events with a stable messageId.
 * `signal` aborts in-flight provider work when the run is cancelled.
 * `overrides` is set only when a per-iteration decision changed something.
 */
export type ModelCallFn = (
  model: string,
  messages: ChatCompletionMessageParam[],
  tools: ToolRegistry,
  onTextDelta?: (delta: string) => void,
  signal?: AbortSignal,
  overrides?: ModelCallOverrides,
) => Promise<ModelTurn>;

/**
 * Account capacity, supplied by the host (e.g. the Ollama session/weekly
 * balance). Every method is synchronous and reads host-cached state, so the
 * loop never waits on the network. Omitted = capacity is never a gate.
 */
export type CapacityGate = {
  /** Checked before each model call. A reason pauses the run (no final call). */
  pauseReason(): string | null;
  /** While true, progress steering uses tighter marks. */
  conserve(): boolean;
  /** A model-call error that means "usage limit reached" → pause reason; else null. */
  limitReasonFor(error: unknown): string | null;
};

export type RunLoopConfig = {
  runId?: string;
  threadId?: string;
  model: string;
  /** Mode name for run.started (e.g. HOME_MODE.name). */
  mode: string;
  /** Host-applied Ask | Agent. Loop refuses write/exec when ask. */
  posture?: RunPosture;
  limits?: Partial<AgentLimits>;
  /** Higher limits the run gets at its first browser call that works: page views cost far more than chat. */
  browserLimits?: Partial<AgentLimits>;
  /** The run's model can see images. Without it, an image a tool returns (a screenshot) is not shown. */
  supportsVision?: boolean;
  /**
   * Store an image for the user as a file of the thread, and return its
   * reference. The host injects it; without it a tool's image is not kept.
   */
  saveImage?: (dataUrl: string) => Promise<ToolArtifact | null>;
  /** Heuristic size of the first request envelope (system + tools + messages). */
  estimatedPromptTokens?: number;
  /** Per-layer breakdown from assembleContext. */
  contextReport?: ContextReport;
  /** Aborted when RunManager.cancel runs. */
  signal?: AbortSignal;
  /** Origin for ToolContext (default chat). */
  origin?: ToolOrigin;
  /** Bound workspace for file tools. */
  workspaceRoot?: string;
  /** Host blob store for full web pages (optional; loop keeps an in-run cache). */
  putBlob?: (text: string) => Promise<string>;
  /**
   * Record every model call's exact input and output as blobs through
   * `putBlob`, referenced from `llm_request` / `llm_response`. Needs `putBlob`.
   */
  recordCalls?: boolean;
  readBlob?: (
    sha256: string,
    offset?: number,
    length?: number,
  ) => Promise<string>;
  /** Mid-turn direction picker. A skip defers: the run ends with a summary of the options, never a picked path. */
  offerChoice?: (request: ChoiceRequest) => Promise<ChoiceResult>;
  /**
   * Harness spawn approval (the decision table's ask tier). Undefined where
   * nobody can answer (the isolated CLI run): the spawn is refused, fail
   * closed. The manager wires this; hosts opt in via StartRunOptions.
   */
  requestApproval?: (request: ApprovalRequest) => Promise<ApprovalResult>;
  /**
   * Live allow rules for the bound workspace, read at each evaluation (not a
   * run-start snapshot): a session allow granted at the prompt must govern
   * the next spawn in the same run. The host is the one writer.
   */
  approvalRules?: () => readonly ApprovalRule[];
  /** Legacy trace callback (eval harness). Kept for backward compat. */
  trace?: (event: TraceEvent) => void;
  /** If provided, emits AgentEvents for SSE / UI consumers. */
  emit?: (event: AgentEventWithoutSeq) => void;
  /**
   * Host persistence seam: called when the loop appends a durable turn.
   * Not used for SSE preview deltas. Host owns append (ledger in M1).
   */
  onMessage?: (record: LedgerRecord, meta?: LedgerAppendMeta) => void | Promise<void>;
  /**
   * Host reads the live plan. When a Final plan still has open todos,
   * the loop nudges once, then finishes incomplete instead of a clean stop.
   */
  hasOpenPlanWork?: () => boolean | Promise<boolean>;
  /**
   * A scope (what the user's current request covers) is recorded on the
   * plan. With one, open in-scope todos end the run on its plan limit after
   * the nudge; without one, the answer stands after it (policy/finish).
   */
  isPlanScoped?: () => boolean | Promise<boolean>;
  /**
   * The run's task record changed (a finding recorded, sub-agent findings
   * merged). The host stores it so a run that dies keeps what it found.
   */
  onTaskRecord?: (task: TaskStateSnapshot) => void;
  /** Budget for mid-turn tool-result stubbing. Defaults to DEFAULT_CONTEXT_BUDGET. */
  contextBudget?: ContextBudget;
  /** Harness switches resolved by the host at run start. Defaults to DEFAULT_HARNESS_FLAGS. */
  flags?: HarnessFlags;
  /**
   * Commands this folder named as its check. Empty = only the command-word
   * heuristic counts. The host discovers; the loop does not invent Nx.
   */
  proof?: ProofCatalog;
  /**
   * The code the host is running (read once at host start), recorded on
   * `run_start` so an eval knows what it measured, not what the repo says now.
   */
  harnessVersion?: HarnessVersion;
  /**
   * Model-role picks resolved by the host at run start (file > env > run's
   * model), recorded on run.started / run_start for eval attribution.
   */
  modelSettings?: ResolvedModelSettings;
  /**
   * Sub-agent runner. The loop binds it to this run (signal, budget,
   * capabilities) when the registry has `delegate`.
   */
  subagents?: SubagentSpawner;
  /** 0 for a user run, 1 for a sub-agent. */
  depth?: number;
  /** Set on sub-agent runs, for traces. */
  parentRunId?: string;
  /** The user's `/` picks for this send (already in the prompt as Loaded skills). */
  pinnedSkills?: string[];
  /** Account capacity gate; children share the parent's. */
  capacity?: CapacityGate;
  /**
   * Optional System 1 scorer for this run. Omitted = never consulted, and
   * every decision uses its deterministic default (today's behaviour).
   */
  system1?: System1Port;
  /**
   * Thinking choices for this run, built by the host from the model's own
   * /api/show values and the user's pick. Its baseline matches the
   * reasoning_effort the modelCall closure already sends.
   */
  effortPolicy?: EffortPolicy;
  /**
   * What this thread's earlier web calls made fetchable (from its ledger).
   * Without it, only the text of web tool rows in `messages` counts.
   */
  webTrust?: WebTrust;
  /**
   * Host-injected browser port. The loop copies it onto ToolContext.
   * Children are started without this field.
   */
  browser?: BrowserPort;
};

/** What a sub-agent inherits from (and reports back to) its parent run. */
export type SubagentParent = {
  runId: string;
  threadId: string;
  model: string;
  depth: number;
  posture: RunPosture;
  signal: AbortSignal;
  workspaceRoot?: string;
  /** Parent registry names; a child's tools are a subset. */
  toolNames: string[];
  contextBudget: ContextBudget;
  /** Children run with the parent's switches. */
  flags: HarnessFlags;
  /** Parent's unspent prompt-token budget, when capped. */
  remainingPromptTokens?: number;
  /** Parent conversation for an advisor fork. */
  forkMessages: () => ChatCompletionMessageParam[];
  /** What the user asked the parent in this turn, in their own words (a review brief quotes it). */
  userRequest?: string;
  /** What the parent may fetch; an advisor reading its conversation inherits it. */
  webTrust: () => WebTrust;
  /** Parent stream, for subrun.* markers. */
  emit?: (event: AgentEventWithoutSeq) => void;
  /** The user's `/` picks for this send; profiles may inherit them. */
  pinnedSkills?: string[];
  /** Roll the child's spend into the parent's usage and budget. */
  chargeUsage: (usage: RunUsage) => void;
  /** The parent's capacity gate; a child pauses on the same account limits. */
  capacity?: CapacityGate;
  /** The parent records its model calls; children record theirs too. */
  recordCalls?: boolean;
  /** The parent's trace (through its task state): child findings merge into the parent's record. */
  trace?: (event: TraceEvent) => void;
  /** The parent's current step, for events it traces about the child. */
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
  /** Present when status is incomplete due to a loop gate. */
  limitReason?: string;
  /** Token spend, own + sub-agents. */
  usage: RunUsage;
  /** The context after the final answer, when the host passed a starting report. */
  contextReport?: ContextReport;
  /** Task state at the end of the run (findings, evidence); a sub-agent's report is built from it. */
  task?: TaskStateSnapshot;
};
