import type {
  ChatCompletionMessageParam,
  ChatCompletionMessageToolCall,
} from 'openai/resources/chat/completions';

import {
  BROWSER_LIMITS,
  DEFAULT_CONTEXT_BUDGET,
  DEFAULT_HARNESS_FLAGS,
  reshapePaybackShare,
  type AgentEventWithoutSeq,
  type ContextBudget,
  type HarnessFlags,
  type LedgerAppendMeta,
  type RunPosture,
  type RunUsage,
  type TokenUsage,
  type ToolArtifact,
  type ToolOrigin,
  type TraceEvent,
  type WebTrust,
} from '@agent/agent-models';

import { refreshContextReport } from '../context/assemble-context';
import {
  currentUserRequest,
  HARNESS_NOTE_PREFIX,
  IMAGE_HEADER,
  harnessMessage,
} from '../context/message-origin';
import { isResident, ReadDedupe, RereadBudget, type Recap } from '../context/residency';
import type { TaskStateTracker } from '../state/task-state';
import { runCapabilities, traitsResolver, type RunCapabilities, type TraitsOf } from '../tools/traits';
import type { Tool, ToolRegistry } from '../tools/types';
import { createCallRecorder, type CallRecorder } from './call-record';
import { resolveLimits, type AgentLimits } from './limits';
import { PageRun } from './page-run';
import { tracePolicyDecision } from './policy-trace';
import { progressScope } from '../policy';
import { Admission } from './admission';
import { ProgressSteering } from './progress-steering';
import { RunBudget } from './run-budget';
import { preview, ToolCallRecord } from './tool-call-record';
import { toLedgerRecord } from './to-ledger-record';
import type { ModelCallFn, RunLoopConfig, RunLoopResult } from './types';
import { WebSourceStore } from './web-sources';

export type LoopTrace = (event: TraceEvent) => void;
export type LoopConfig = RunLoopConfig & {
  runId: string;
  trace: LoopTrace;
  /** Task state reduced from this run's trace (see state/task-state.ts). */
  task: TaskStateTracker;
};
export type CoreResult = Omit<RunLoopResult, 'usage'>;

/**
 * Everything one run shares across its phases (model call, tool turn,
 * residency, steering, finish). Fixed fields are set once in
 * createRunState; the counters below them change as the run goes.
 */
export type RunState = {
  readonly config: LoopConfig;
  readonly modelCall: ModelCallFn;
  /** The live prompt. Phases append to it; the prefix before runStart is never rewritten. */
  readonly messages: ChatCompletionMessageParam[];
  readonly tools: ToolRegistry;
  /** What each of this run's tools declares about its calls (tools/traits.ts). */
  readonly traitsOf: TraitsOf;
  /** What this run can do (edit, check, record, delegate), from its tools' traits. */
  readonly can: RunCapabilities;
  readonly runId: string;
  readonly threadId: string;
  readonly signal: AbortSignal | undefined;
  readonly origin: ToolOrigin;
  readonly posture: RunPosture;
  readonly limits: AgentLimits;
  readonly runStartedAt: number;
  /** Index of the first message this run appends. */
  readonly runStart: number;
  /**
   * What the user asked in this turn, in their own words (no harness context
   * header). Taken when the run starts: the user-role messages the loop
   * appends later (harness notes, the task record) are not the user's.
   */
  readonly userRequest: string | undefined;
  readonly contextBudget: ContextBudget;
  readonly flags: HarnessFlags;
  /** Wraps config.trace and feeds turnSignals. */
  readonly trace: LoopTrace;
  /** Phase, working set and evidence for this run, read-only to the loop. */
  readonly task: TaskStateTracker;
  /** Wraps config.emit and adds run spend to completion events. */
  readonly emit: ((event: AgentEventWithoutSeq) => void) | undefined;
  readonly budget: RunBudget;
  readonly steering: ProgressSteering;
  /** Whether each tool call runs, is answered instead, or ends the run (loop/admission.ts). */
  readonly admission: Admission;
  readonly webSources: WebSourceStore;
  readonly recorder: CallRecorder | null;
  readonly record: ToolCallRecord;
  readonly readDedupe: ReadDedupe;
  /** Web pages in this run: the view in the prompt, this turn's order, refused sites, circles. */
  readonly page: PageRun;
  /** The run's re-read budget (context/residency): bounds refills after evictions. */
  readonly reread: RereadBudget;
  /** Calls served past that budget: carded by the next free working-set pass. */
  readonly ephemeralCalls: Set<string>;
  /** load_skill results still resident in full: tool_call_id → name + iteration. */
  readonly skillLoads: Map<string, { name: string; iteration: number }>;
  /** What each web call made fetchable, until its row is written. */
  readonly trustByCall: Map<string, WebTrust>;
  /** An image a tool asked to show with its result, until its row is written: tool_call_id to data URL. */
  readonly pendingImages: Map<string, string>;
  /** Files a call stored for the user, until its row is written: tool_call_id to its artifacts. */
  readonly artifactsByCall: Map<string, ToolArtifact[]>;
  /** Screenshots in the live prompt, oldest first. */
  readonly shownImages: ChatCompletionMessageParam[];
  /** Effort-router rule inputs, read from traced events; cleared after every model call. */
  readonly turnSignals: { toolError: boolean; wrote: boolean; nudged: boolean };

  iterations: number;
  totalToolCalls: number;
  planWorkNudges: number;
  lastLimitReason: string | undefined;
  advisorHinted: boolean;
  /** The higher limits of a run that uses the browser were given (`raiseForBrowser`). */
  browserLimitsGiven: boolean;
  /** Set when a tool (sub-agent `report`) asks to end the run with this answer. */
  stopContent: string | undefined;
  /** Effort escalation fired: later calls use one rung above the baseline. */
  /** Evidence count when effort was escalated (policy/effort escalationStep); null while not raised. */
  escalatedAt: number | null;
  /** The stop check already sent the run back once. */
  stopChecked: boolean;
  /** Consecutive turns whose only call was one read-stage tool. */
  serialReadTurns: number;
  /** This turn's single read result carries the serial-reads note. */
  serialReadNoteDue: boolean;
  /** One-shot advice for the next harness card (consumed when the card is built). */
  readonly advisories: string[];
  /** Fingerprints of the previous call's messages, for the prefix-stability measure. */
  promptKeys: string[];
  /**
   * Blob of the whole task record, stored by the residency pass when the
   * record outgrows the card's budget; the card names it for recall.
   */
  recordBlobSha: string | undefined;
  /**
   * Findings already written into the prompt history as the task record
   * message: the card shows only those recorded after it.
   */
  recordedThrough: number;
  /** Local hash of the record text that blob holds, so it is stored again only when the record changed. */
  recordBlobKey: string | undefined;
  /**
   * How many of `messages` the last model call sent: the prefix the
   * provider may have cached. Messages appended since were never cached, so
   * a reshape does not re-bill them (context/reshape-cost).
   */
  cachedThrough: number;
  /**
   * The run's recap: what stands for its folded steps, written at
   * `runStart` as one message (`renderRecap`). Null until the first fold.
   * Only the residency pass sets it, together with that message.
   */
  recap: Recap | null;
  /**
   * Break-even share for an optional prompt reshape, from the run model's
   * prices (`reshapePaybackShare`): freed tokens must be at least this share
   * of the cached tokens the reshape re-bills.
   */
  readonly reshapeShare: number;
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
  const turnSignals = { toolError: false, wrote: false, nudged: false };
  const trace: LoopTrace = (event) => {
    if (event.type === 'tool_error') turnSignals.toolError = true;
    else if (
      event.type === 'tool_start' &&
      // A change, a command, a sub-agent or an action on a page: the run acted.
      ['change', 'command', 'subagent', 'act'].includes(traitsOf(event.toolName)?.effect ?? '')
    ) {
      turnSignals.wrote = true;
    } else if (event.type === 'budget_warning') {
      // A stall note is not trouble that raises effort: the effort floor
      // already holds the baseline while no evidence comes in (policy/effort),
      // and a rung above it is not wanted on a stall (project decision,
      // 2026-11-14: the top level is more prone to invented findings).
      turnSignals.nudged = true;
    }
    config.trace(event);
  };
  // run.completed and turn.completed carry run spend so the UI meter and
  // offline traces never have to sum per-call usage themselves.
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
  // Stall advice for every capped top-level run; the research gate only for
  // one that can edit instead (policy/progress progressScope).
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
  const webSources = new WebSourceStore({
    ...(config.putBlob ? { putBlob: config.putBlob } : {}),
    ...(config.readBlob ? { readBlob: config.readBlob } : {}),
  });
  webSources.seed(messages, config.webTrust);

  const state: RunState = {
    config,
    modelCall,
    messages,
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
    runStart: messages.length,
    userRequest: currentUserRequest(messages),
    contextBudget,
    flags: config.flags ?? DEFAULT_HARNESS_FLAGS,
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
      config.recordCalls && config.putBlob ? createCallRecorder(config.putBlob) : null,
    // The record appends through the state, so its rows land in the same prompt and ledger.
    record: new ToolCallRecord(
      config.runId,
      emit,
      (message, meta) => appendDurable(state, message, meta),
      (toolCall) => argsPreviewOf(tools, toolCall),
    ),
    readDedupe: new ReadDedupe(),
    page: new PageRun((toolCallId) =>
      state.messages.some(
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
    trustByCall: new Map(),
    pendingImages: new Map(),
    artifactsByCall: new Map(),
    shownImages: [],
    turnSignals,
    iterations: 0,
    totalToolCalls: 0,
    planWorkNudges: 0,
    lastLimitReason: undefined,
    advisorHinted: false,
    stopContent: undefined,
    escalatedAt: null,
    stopChecked: false,
    serialReadTurns: 0,
    serialReadNoteDue: false,
    advisories: [],
    promptKeys: [],
    recordBlobSha: undefined,
    recordedThrough: 0,
    recordBlobKey: undefined,
    // The history before this run was the previous run's prompt.
    cachedThrough: messages.length,
    recap: null,
    reshapeShare: reshapePaybackShare(config.model),
  };
  return state;
}

export { toolStage } from '../tools/traits';

/** The tool's own compact view of its arguments, so UI labels are not poisoned by truncated text. */
export function toolArgsPreview(tool: Tool | undefined, args: unknown): string {
  const shaped =
    tool?.previewArgs && args && typeof args === 'object' && !Array.isArray(args)
      ? tool.previewArgs(args as Record<string, unknown>)
      : args;
  return preview(shaped, 200);
}

/** Args preview for a call that never ran; unparsable arguments preview as empty. */
function argsPreviewOf(
  tools: ToolRegistry,
  toolCall: ChatCompletionMessageToolCall,
): string {
  if (toolCall.type !== 'function') return '';
  let args: unknown = {};
  try {
    args = JSON.parse(toolCall.function.arguments);
  } catch {
    // keep the empty preview
  }
  return toolArgsPreview(tools.byName.get(toolCall.function.name), args);
}

/** What appending a durable turn reads and writes. */
export type DurableView = Pick<RunState, 'messages'> & { readonly config: Pick<LoopConfig, 'onMessage'> };

/** A durable turn: joins the live prompt and the host ledger. */
export async function appendDurable(
  s: DurableView,
  message: ChatCompletionMessageParam,
  meta?: LedgerAppendMeta,
): Promise<void> {
  s.messages.push(message);
  if (s.config.onMessage) {
    await s.config.onMessage(toLedgerRecord(message), meta);
  }
}

/** What noting a limit writes (`lastLimitReason`) and where it reports it. */
export type LimitView = Pick<RunState, 'lastLimitReason' | 'trace' | 'emit' | 'runId' | 'iterations'>;

export function noteLimit(s: LimitView, reason: string): void {
  s.lastLimitReason = reason;
  s.trace({
    type: 'limit',
    runId: s.runId,
    iteration: s.iterations,
    reason,
  });
  s.emit?.({ type: 'limit.hit', runId: s.runId, reason });
}

/** What a turn's completion event reads. */
export type TurnCompletedView = Pick<
  RunState,
  'messages' | 'tools' | 'emit' | 'runId' | 'limits' | 'browserLimitsGiven'
> & {
  readonly config: Pick<LoopConfig, 'contextReport'>;
};

export function emitTurnCompleted(s: TurnCompletedView, iteration: number, usage?: TokenUsage): void {
  const contextReport = s.config.contextReport
    ? refreshContextReport(s.config.contextReport, s.messages, s.tools, usage)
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
  for (const key of ['maxIterations', 'maxToolCalls', 'maxPromptTokens', 'maxWallMs'] as const) {
    const now = s.limits[key];
    const higher = browserLimits[key];
    // An absent limit means no limit.
    if (now !== undefined && higher !== undefined) s.limits[key] = Math.max(now, higher);
  }
  tracePolicyDecision(s, 'boundary', ['limits:browser'], 'first browser call that worked', {
    ...(s.limits.maxPromptTokens !== undefined ? { maxPromptTokens: s.limits.maxPromptTokens } : {}),
  });
}

/**
 * Loop control the model must read as the harness speaking, not the user
 * changing their mind. Joins the live prompt only, never the ledger.
 */
export function pushHarnessNote(s: Pick<RunState, 'messages' | 'flags'>, text: string): void {
  s.messages.push(harnessMessage('note', s.flags.harnessNotes ? `${HARNESS_NOTE_PREFIX} ${text}` : text));
}

type ImageView = Pick<RunState, 'messages' | 'pendingImages' | 'shownImages'>;

function showToolImage(s: ImageView, toolCallId: string): void {
  const dataUrl = s.pendingImages.get(toolCallId);
  if (dataUrl === undefined) return;
  s.pendingImages.delete(toolCallId);
  const oldest = s.shownImages[0];
  if (s.shownImages.length >= BROWSER_LIMITS.liveImages && oldest) {
    const at = s.messages.indexOf(oldest);
    if (at !== -1) {
      s.messages[at] = harnessMessage('note', '(stub) 1 screenshot omitted');
    }
    s.shownImages.shift();
  }
  const message = harnessMessage('image', [
    { type: 'text', text: IMAGE_HEADER },
    { type: 'image_url', image_url: { url: dataUrl } },
  ]);
  s.messages.push(message);
  s.shownImages.push(message);
}

/** Screenshots for this turn, after its tool rows. Live prompt only. */
export function showToolImages(s: ImageView): void {
  for (const toolCallId of [...s.pendingImages.keys()]) {
    showToolImage(s, toolCallId);
  }
}

export function lastAssistantContent(s: Pick<RunState, 'messages'>): string {
  for (let i = s.messages.length - 1; i >= 0; i--) {
    const message = s.messages[i];
    if (message?.role !== 'assistant') continue;
    return typeof message.content === 'string' ? message.content : '';
  }
  return '';
}
