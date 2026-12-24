/** Shared per-run state and factory used across loop phases. */
import type {
  ChatCompletionMessageParam,
  ChatCompletionMessageToolCall,
} from 'openai/resources/chat/completions';

import {
  DEFAULT_CONTEXT_BUDGET,
  DEFAULT_HARNESS_FLAGS,
  modelPrice,
  reshapePaybackShare,
  type AgentEventWithoutSeq,
  type ContextBudget,
  type HarnessFlags,
  type LedgerAppendMeta,
  type RunPosture,
  type RunUsage,
  type TokenUsage,
  type ToolOrigin,
  type TraceEvent,
} from '@agent/agent-models';

import { isResident } from '../context/cards';
import { refreshContextReport } from '../context/context-report';
import {
  currentUserRequest,
  HARNESS_NOTE_PREFIX,
  harnessMessage,
} from '../context/message-origin';
import { ReadDedupe, RereadBudget } from '../context/read-dedupe';
import type { Recap } from '../context/recap';
import { progressScope } from '../policy';
import type { TaskStateTracker } from '../state/task-state';
import {
  runCapabilities,
  traitsResolver,
  type RunCapabilities,
  type TraitsOf,
} from '../tools/traits';
import type { Tool, ToolRegistry } from '../tools/types';
import { Admission } from './admission';
import { CallAttachments } from './call-attachments';
import { createCallRecorder, type CallRecorder } from './call-record';
import { EffortControl } from './effort-control';
import { resolveLimits, type AgentLimits } from './limits';
import { PageRun } from './page-run';
import { PlanFollow } from './plan-follow';
import { ProgressSteering } from './progress-steering';
import { Prompt } from './prompt';
import { RunBudget } from './run-budget';
import { SerialReads } from './serial-reads';
import { preview, ToolCallRecord } from './tool-call-record';
import { toLedgerRecord } from './to-ledger-record';
import { tracePolicyDecision, traceStep } from './trace-step';
import type { ModelCallFn, RunLoopConfig, RunLoopResult } from './types';
import { WebSourceStore } from './web-sources';

type LoopTrace = (event: TraceEvent) => void;
export type LoopConfig = RunLoopConfig & {
  runId: string;
  trace: LoopTrace;
  task: TaskStateTracker;
};
export type CoreResult = Omit<RunLoopResult, 'usage'>;

/** What the phases of one run share. Grouped by what a field is for; the modules own their own state. */
export type RunState = {
  // The run as it was asked for: never changes.
  readonly config: LoopConfig;
  readonly runId: string;
  readonly threadId: string;
  readonly origin: ToolOrigin;
  readonly posture: RunPosture;
  readonly flags: HarnessFlags;
  readonly contextBudget: ContextBudget;
  readonly userRequest: string | undefined;
  readonly runStartedAt: number;
  readonly signal: AbortSignal | undefined;
  readonly modelCall: ModelCallFn;
  readonly tools: ToolRegistry;
  readonly traitsOf: TraitsOf;
  readonly can: RunCapabilities;
  /** The host's prices say how much of a cache break a reshape may cost. */
  readonly reshapeShare: number;

  // Where the run reports.
  readonly trace: LoopTrace;
  readonly emit: ((event: AgentEventWithoutSeq) => void) | undefined;
  readonly record: ToolCallRecord;
  readonly recorder: CallRecorder | null;

  // The prompt, and what is known about the results in it.
  readonly prompt: Prompt;
  readonly readDedupe: ReadDedupe;
  readonly reread: RereadBudget;
  /** Re-reads past the budget: their results leave at the next boundary. */
  readonly ephemeralCalls: Set<string>;
  /** Skill instructions in the prompt, by the call that loaded them. */
  readonly skillLoads: Map<string, string>;
  readonly attachments: CallAttachments;
  readonly webSources: WebSourceStore;
  /** This run's older steps, once they were folded. */
  recap: Recap | null;
  /** The task record as the prompt's history holds it, and where its full text is stored. */
  readonly taskRecord: {
    /** Findings the record message in the history covers. */
    inHistory: number;
    overflowSha?: string;
    overflowKey?: string;
  };
  /** Message keys of the last model call, to measure how much of the prefix held. */
  promptKeys: string[];

  // What decides the next step.
  readonly task: TaskStateTracker;
  /** One object every reader holds, so a raise (`raiseForBrowser`) reaches them all. */
  readonly limits: AgentLimits;
  readonly budget: RunBudget;
  readonly admission: Admission;
  readonly steering: ProgressSteering;
  readonly effort: EffortControl;
  readonly page: PageRun;
  readonly serialReads: SerialReads;
  readonly plan: PlanFollow;
  /** One-time advice waiting for the next harness card. */
  readonly advisories: string[];

  // Counters and once-per-run switches.
  iterations: number;
  totalToolCalls: number;
  planChecked: boolean;
  advisorHinted: boolean;
  browserLimitsGiven: boolean;
  stopChecked: boolean;
  lastLimitReason: string | undefined;
  /** Set when a tool asked to end the run with this answer. */
  stopContent: string | undefined;
};

export function createRunState(
  modelCall: ModelCallFn,
  messages: ChatCompletionMessageParam[],
  tools: ToolRegistry,
  config: LoopConfig,
  usage: RunUsage,
  runStartedAt: number,
): RunState {
  const limits = resolveLimits(config.limits);
  const traitsOf = traitsResolver((name) => tools.byName.get(name)?.traits);
  const can = runCapabilities(tools.byName.keys(), traitsOf);
  const effort = new EffortControl(traitsOf);
  const trace: LoopTrace = (event) => {
    effort.observe(event);
    config.trace(event);
  };
  const emit = config.emit
    ? (event: AgentEventWithoutSeq) => {
        if (event.type === 'run.completed') {
          config.emit!({ ...event, usage: budget.snapshot() });
        } else if (event.type === 'turn.completed') {
          config.emit!({ ...event, runUsage: budget.snapshot() });
        } else {
          config.emit!(event);
        }
      }
    : undefined;
  const posture = config.posture ?? 'agent';
  const contextBudget = config.contextBudget ?? DEFAULT_CONTEXT_BUDGET;
  const budget = new RunBudget(usage, limits, runStartedAt);
  const steering = new ProgressSteering(
    budget,
    progressScope({
      capped: limits.maxPromptTokens !== undefined,
      depth: config.depth ?? 0,
      posture,
      canEdit: can.edit,
    }),
    () => config.capacity?.conserve() === true,
    () => config.task.evidenceCount,
    () => config.task.taskClass,
    () => config.task.stepsSinceEvidence,
  );
  const flags = config.flags ?? DEFAULT_HARNESS_FLAGS;
  const plan = new PlanFollow({
    runId: config.runId,
    read: config.readPlan,
    show: flags.planFollow && posture === 'agent',
    remind: flags.planTrigger && posture === 'agent' && can.edit,
  });
  const webSources = new WebSourceStore({
    ...(config.putBlob ? { putBlob: config.putBlob } : {}),
    ...(config.readBlob ? { readBlob: config.readBlob } : {}),
  });
  webSources.seed(messages, config.webTrust);
  const prompt = new Prompt(messages);

  const state: RunState = {
    config,
    modelCall,
    prompt,
    tools,
    traitsOf,
    can,
    runId: config.runId,
    threadId: config.threadId ?? 'unknown',
    signal: config.signal,
    origin: config.origin ?? 'chat',
    posture,
    limits,
    runStartedAt,
    userRequest: currentUserRequest(messages),
    contextBudget,
    flags,
    trace,
    task: config.task,
    emit,
    budget,
    steering,
    admission: new Admission({
      traitsOf,
      get maxToolCalls() {
        return limits.maxToolCalls;
      },
      maxRepeatedToolCalls: limits.maxRepeatedToolCalls,
    }),
    webSources,
    recorder:
      config.recordCalls && config.putBlob
        ? createCallRecorder(config.putBlob)
        : null,
    record: new ToolCallRecord(
      config.runId,
      emit,
      (message, meta) => appendDurable(state, message, meta),
      (toolCall) => argsPreviewOf(tools, toolCall),
    ),
    readDedupe: new ReadDedupe(),
    page: new PageRun((toolCallId) =>
      state.prompt.list.some(
        (message) =>
          message.role === 'tool' &&
          message.tool_call_id === toolCallId &&
          typeof message.content === 'string' &&
          isResident(message.content),
      ),
    ),
    browserLimitsGiven: false,
    reread: new RereadBudget(contextBudget.windowTokens),
    ephemeralCalls: new Set(),
    skillLoads: new Map(),
    attachments: new CallAttachments(),
    effort,
    serialReads: new SerialReads(),
    plan,
    iterations: 0,
    totalToolCalls: 0,
    planChecked: false,
    lastLimitReason: undefined,
    advisorHinted: false,
    stopContent: undefined,
    stopChecked: false,
    advisories: [],
    promptKeys: [],
    taskRecord: { inHistory: 0 },
    recap: null,
    reshapeShare: reshapePaybackShare(config.price ?? modelPrice(config.model)),
  };
  return state;
}

/** The tool's own compact view of its arguments, so UI labels are not poisoned by truncated text. */
export function toolArgsPreview(tool: Tool | undefined, args: unknown): string {
  const shaped =
    tool?.previewArgs &&
    args &&
    typeof args === 'object' &&
    !Array.isArray(args)
      ? tool.previewArgs(args as Record<string, unknown>)
      : args;
  return preview(shaped, 200);
}

function argsPreviewOf(
  tools: ToolRegistry,
  toolCall: ChatCompletionMessageToolCall,
): string {
  if (toolCall.type !== 'function') return '';
  let args: unknown = {};
  try {
    args = JSON.parse(toolCall.function.arguments);
  } catch {}
  return toolArgsPreview(tools.byName.get(toolCall.function.name), args);
}

/** A durable turn: joins the live prompt and the host ledger. */
export async function appendDurable(
  s: RunState,
  message: ChatCompletionMessageParam,
  meta?: LedgerAppendMeta,
): Promise<void> {
  s.prompt.append(message);
  if (s.config.onMessage) {
    await s.config.onMessage(toLedgerRecord(message), meta);
  }
}

export function noteLimit(s: RunState, reason: string): void {
  s.lastLimitReason = reason;
  traceStep(s, {
    type: 'limit',
    reason,
  });
  s.emit?.({ type: 'limit.hit', runId: s.runId, reason });
}

export function emitTurnCompleted(
  s: RunState,
  iteration: number,
  usage?: TokenUsage,
): void {
  const contextReport = s.config.contextReport
    ? refreshContextReport(
        s.config.contextReport,
        s.prompt.list,
        s.tools,
        usage,
      )
    : undefined;
  s.emit?.({
    type: 'turn.completed',
    runId: s.runId,
    iteration,
    ...(usage ? { usage } : {}),
    ...(contextReport ? { contextReport } : {}),
    ...(s.browserLimitsGiven && s.limits.maxPromptTokens !== undefined
      ? { maxPromptTokens: s.limits.maxPromptTokens }
      : {}),
  });
}

/**
 * The first browser call that worked: give the run the host's higher limits,
 * once. Every reader (the loop, the budget, admission, the card) holds this
 * one object, so they rise together. Never lowers a limit.
 */
export function raiseForBrowser(s: RunState): void {
  const { browserLimits } = s.config;
  if (s.browserLimitsGiven || !browserLimits) return;
  s.browserLimitsGiven = true;
  for (const key of [
    'maxIterations',
    'maxToolCalls',
    'maxPromptTokens',
    'maxWallMs',
  ] as const) {
    const now = s.limits[key];
    const higher = browserLimits[key];
    if (now !== undefined && higher !== undefined)
      s.limits[key] = Math.max(now, higher);
  }
  tracePolicyDecision(
    s,
    'boundary',
    ['limits:browser'],
    'first browser call that worked',
    {
      ...(s.limits.maxPromptTokens !== undefined
        ? { maxPromptTokens: s.limits.maxPromptTokens }
        : {}),
    },
  );
}

/**
 * Loop control the model must read as the harness speaking, not the user
 * changing their mind. Joins the live prompt only, never the ledger.
 */
export function pushHarnessNote(s: RunState, text: string): void {
  s.prompt.append(
    harnessMessage(
      'note',
      s.flags.harnessNotes ? `${HARNESS_NOTE_PREFIX} ${text}` : text,
    ),
  );
}

export function lastAssistantContent(s: RunState): string {
  const list = s.prompt.list;
  for (let i = list.length - 1; i >= 0; i--) {
    const message = list[i];
    if (message?.role !== 'assistant') continue;
    return typeof message.content === 'string' ? message.content : '';
  }
  return '';
}
