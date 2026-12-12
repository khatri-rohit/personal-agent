import type { ContextReportLayer, ContextWindowSource } from './context.js';
import type { HarnessFlags, HarnessVersion } from './flags.js';
import type { RunUsage, TokenUsage } from './run.js';
import type { System1EffortTrace, System1RunReport } from './system1.js';
import type { SubagentReportStatus, SubagentStatus, SubagentThoroughness } from './subagent.js';
import type { TaskFinding, TaskPhase, TaskShape, TaskStateSnapshot } from './task-state.js';
import type { ToolStage } from './tool-context.js';

/**
 * One message as sent to the model: its sha256 is the key of a blob holding
 * `JSON.stringify(message)` in the thread's blob store.
 */
export type TraceMessageRef = {
  role: string;
  sha: string;
  /** Length of the message's text content. */
  chars: number;
  /** Tool messages: the call they answer. */
  toolCallId?: string;
  /** Assistant messages: the calls they made. */
  toolCallIds?: string[];
};

/** Exactly what one model call was sent (recorded when the host turns recording on). */
export type TraceCallInput = {
  messages: TraceMessageRef[];
  /** Tool definitions offered; null when tools were off. */
  tools: { sha: string; names: string[] } | null;
};

/**
 * Bumped when a TraceEvent field changes meaning or is removed. Adding an
 * optional field does not bump it. Sinks stamp every line with `v`, so an
 * offline reader (eval / observability app) can parse old traces. The JSONL
 * sink also stamps `ts` and `seq` (per-run-file emit order); order by `seq`.
 */
export const TRACE_SCHEMA_VERSION = 3;

/**
 * Internal execution trace events (console / eval harness / JSONL sink).
 *
 * Distinct from AgentEvent, which is the product protocol for SSE and UI.
 * Both may be emitted during a run. TraceEvents are the observability surface
 * for offline replay and eval debugging — they never flow over SSE.
 */
export type TraceEvent =
  | {
      type: 'run_start';
      runId: string;
      model: string;
      threadId?: string;
      /** Set on sub-agent runs; the parent's runId. */
      parentRunId?: string;
      /** 0 for a user run, 1 for its sub-agents. */
      depth?: number;
      mode?: string;
      posture?: string;
      windowTokens?: number;
      windowSource?: ContextWindowSource;
      /** Prompt size of the first call, split by context layer. */
      occupiedTokens?: number;
      layers?: ContextReportLayer[];
      /** Harness switches this run used (absent on traces from before flags). */
      flags?: HarnessFlags;
      /** The code the host ran (absent on traces from before it, and on hosts that do not know it). */
      harnessVersion?: HarnessVersion;
      /** Provisional task shape from the request (see TaskShape); evidence may correct it. */
      taskShape?: TaskShape;
    }
  | {
      /** The final answer claimed success with no command after the last edit; sent back once. */
      type: 'stop_check';
      runId: string;
      iteration: number;
    }
  | {
      /** A tool error or steering note raised the rest of the run one reasoning rung. */
      type: 'effort_escalated';
      runId: string;
      iteration: number;
      from: string;
      to: string;
      reason: 'tool_error' | 'steering';
    }
  | {
      type: 'llm_request';
      runId: string;
      iteration: number;
      /** Heuristic size of the prompt about to be sent. */
      estimatedPromptTokens?: number;
      /** reasoning_effort sent on this call, when set. */
      reasoningEffort?: string;
      /** A tools-off final call (limit handoff, deferred choice), not a new iteration. */
      final?: true;
      input?: TraceCallInput;
    }
  | {
      type: 'llm_response';
      runId: string;
      iteration: number;
      finishReason: string | null;
      hasToolCalls: boolean;
      contentPreview?: string;
      /** Provider-reported token counts for this iteration, when available. */
      usage?: TokenUsage;
      /** The provider's raw `usage` object, as sent (which counters it reports). */
      providerUsage?: Record<string, unknown>;
      /** Model call + stream time. */
      durationMs?: number;
      /** Provider sent no usage; the run charged the local estimate. */
      usageEstimated?: boolean;
      final?: true;
      /** The assistant message returned, as a blob ref (recorded runs only). */
      output?: { sha: string };
    }
  | {
      type: 'tool_start';
      runId: string;
      iteration: number;
      toolName: string;
      /** The model's tool_call id: links start, complete/error, ledger row and evictions. */
      toolCallId?: string;
      /** The tool's scheduling class, as the loop ran it. */
      stage?: ToolStage;
      args: unknown;
    }
  | {
      type: 'tool_complete';
      runId: string;
      iteration: number;
      toolName: string;
      toolCallId?: string;
      durationMs: number;
      resultPreview: string;
      /** Full result length before any preview clipping. */
      resultChars?: number;
      /** From the tool's own classifier, when it has one (`Tool.classify`). */
      outcome?: 'ok' | 'error';
      exitCode?: number;
      /** A browser call that led to a page this run had not seen. */
      newPage?: true;
    }
  | {
      type: 'tool_error';
      runId: string;
      iteration: number;
      toolName: string;
      toolCallId?: string;
      error: string;
    }
  | {
      type: 'limit';
      runId: string;
      iteration: number;
      reason: string;
    }
  | {
      type: 'run_finish';
      runId: string;
      iterations: number;
      toolCalls: number;
      status?: string;
      limitReason?: string;
      usage?: RunUsage;
      durationMs?: number;
      /** The run was cancelled (its abort signal fired). */
      cancelled?: true;
    }
  | {
      type: 'memory_gate';
      runId: string;
      /** Loop iteration; omitted when a tool emits outside the loop closure. */
      iteration?: number;
      toolName: 'memory';
      target: 'user' | 'notes' | 'project' | 'skill';
      verdict: 'apply' | 'reject' | 'stage';
      why: string;
    }
  | {
      type: 'context_compacted';
      runId: string;
      threadId: string;
      throughSeq: number;
      briefPreview: string;
    }
  | {
      /** In-run eviction of old tool results into cards. */
      type: 'context_evicted';
      runId: string;
      iteration: number;
      evicted: number;
      beforeTokens: number;
      afterTokens: number;
      /** Tool calls whose results became eviction cards in this pass. */
      toolCallIds?: string[];
      /**
       * Why these left the working set: `superseded` (a later read of the same
       * lines or run of the same command), `cited` (removed past the high
       * mark; a recorded finding cites the file, so the finding stands for
       * it), `budget` (removed past the high mark, down to the low mark in one
       * pass), `ephemeral` (a re-read past the run's re-read budget, carded
       * once the model has seen it). `cold` (not used for a few iterations) is
       * on older traces only. Absent on older traces (size-triggered
       * eviction).
       */
      reason?: 'superseded' | 'cold' | 'cited' | 'budget' | 'ephemeral';
    }
  | {
      /** In-run extractive compaction of older iterations of this turn. */
      type: 'context_compacted_inrun';
      runId: string;
      iteration: number;
      beforeTokens: number;
      afterTokens: number;
      /** Tool calls whose rows were folded into the recap. */
      toolCallIds?: string[];
      /**
       * `residue`: old steps whose results had all left (cards and call
       * arguments only) folded at a boundary. `hard_cap`: the forced
       * mid-run compaction at the window's hard cap. `milestone`: old
       * traces only (folded at a verified checkpoint).
       */
      reason?: 'milestone' | 'residue' | 'hard_cap';
    }
  | {
      /**
       * The one definition of a re-read after removal: a call brought back
       * text the harness had removed from the prompt earlier in this run, so
       * the model paid a step to get it back. Eval and tests count this event;
       * they do not re-derive it from evictions.
       */
      type: 'context_restored';
      runId: string;
      iteration: number;
      toolCallId: string;
      /**
       * `exact`: a read of the same lines, identical text. `overlap`: a read
       * whose lines overlap removed lines of the file, with no edit or
       * terminal command since (so the text is unchanged). `recall`: recall
       * brought back a stored result (removed or spilled) by its sha.
       */
      kind: 'exact' | 'overlap' | 'recall';
      /** The file read; absent for a recall. */
      path?: string;
    }
  | {
      type: 'skill_loaded';
      runId: string;
      iteration?: number;
      name: string;
      /** A file of the pack read with `load_skill({ file })`. */
      file?: string;
      /** Old traces only: a section of a large pack (sections no longer exist). */
      section?: string;
      tokens: number;
      source: 'model' | 'pick' | 'profile';
      /** Which root the pack came from (absent in traces before 2026-11-25). */
      scope?: 'builtin' | 'user' | 'workspace';
    }
  | {
      /** Old traces only: a skill body replaced by its card. No longer written. */
      type: 'skill_evicted';
      runId: string;
      iteration: number;
      name: string;
      residentIterations: number;
    }
  | {
      /** Old traces only: in-run compaction could not get under its low mark. No longer written. */
      type: 'context_prefix_heavy';
      runId: string;
      iteration: number;
      promptTokens: number;
    }
  | {
      type: 'budget_warning';
      runId: string;
      iteration: number;
      reason: string;
      promptTokens: number;
      limitPromptTokens?: number;
    }
  | {
      /** Prompt tokens spent since the last edit or sub-agent report passed the steer mark. */
      type: 'stall_nudge';
      runId: string;
      iteration: number;
      idleTokens: number;
      promptTokens: number;
      limitPromptTokens: number;
    }
  | {
      /** Parent web tool refused until progress (edit or sub-agent report). */
      type: 'research_gate';
      runId: string;
      iteration: number;
      toolName: string;
      idleTokens: number;
    }
  | {
      /** The loop appended a steering note to a tool result. */
      type: 'tool_note';
      runId: string;
      iteration: number;
      toolName: string;
      /** `window_deferred` (flags.windowGuard): the result was stored and left the prompt as a card; `count` is its chars. */
      note: 'read_creep' | 'web_slices' | 'serial_reads' | 'window_deferred';
      count: number;
    }
  | {
      /** One System 1 effort decision (shadow decisions land after the call). */
      type: 'system1_decision';
      runId: string;
      iteration: number;
      decision: System1EffortTrace;
    }
  | {
      /** End-of-run System 1 summary, written even when clean. */
      type: 'system1_report';
      runId: string;
      report: System1RunReport;
    }
  | {
      /** The task state moved to another phase (see TaskPhase). */
      type: 'task_phase';
      runId: string;
      iteration: number;
      from: TaskPhase;
      to: TaskPhase;
      /** The event that moved it, e.g. `edit_file`, `command after edit`, `limit`. */
      cause: string;
    }
  | {
      /** Task state at run end, written just before run_finish. */
      type: 'task_state';
      runId: string;
      state: TaskStateSnapshot;
    }
  | {
      /**
       * What one model call is made of, measured on the messages it was sent
       * (harness card included). Token counts are chars/4 estimates.
       */
      type: 'context_shape';
      runId: string;
      iteration: number;
      messages: number;
      /** Whole prompt (messages only, no tool schemas). */
      promptTokens: number;
      /** Tool results of this run still in full. */
      residentToolTokens: number;
      /**
       * What can no longer leave the prompt: cards of removed results plus
       * the argument text of this run's earlier tool calls.
       */
      residueTokens: number;
      /** Leading messages identical to the previous call's (a cache-stable prefix). */
      prefixStableMessages: number;
      /** Tokens in those leading messages (what the cache can reuse). Absent in traces that predate it. */
      prefixStableTokens?: number;
      /** The harness card on this call (0 when none was sent). Absent in traces that predate it. */
      cardTokens?: number;
    }
  | {
      /**
       * A harness decision with its reasons. `card`: the open items and
       * advice the harness card showed on this call. `guard`: a guard acted
       * instead of running a call (e.g. a repeat answered from earlier).
       * `effort`: the effort floor changed (e.g. held at the baseline while
       * no evidence arrives). `delegation`: a sub-agent brief was capped or
       * refused. `finish`: a done gate sent the answer back. `boundary`:
       * the prompt was reshaped (ids name what triggered it); between
       * boundaries the prompt only grows.
       */
      type: 'policy_decision';
      runId: string;
      iteration: number;
      kind: 'card' | 'guard' | 'effort' | 'delegation' | 'finish' | 'boundary';
      ids: string[];
      /** Why, in one line (absent in traces that predate phase 5). */
      reason?: string;
      /** The task-state values the decision read. */
      inputs?: Record<string, string | number | boolean>;
    }
  | {
      /**
       * A sub-agent's findings and gaps, merged into this (parent) run's task
       * state when the delegate call returns, so the parent's record holds
       * them and it checks the gaps instead of re-verifying the findings.
       */
      type: 'child_findings';
      runId: string;
      iteration: number;
      subRunId: string;
      findings: TaskFinding[];
      openQuestions: string[];
    }
  | {
      /** A sub-agent's end, written to the child's trace: what it spent against its budget and delivered. */
      type: 'child_finish';
      runId: string;
      parentRunId: string;
      profile: string;
      status: SubagentStatus;
      reportStatus?: SubagentReportStatus;
      toolCalls: number;
      /** Own + its children, as charged to the parent. */
      promptTokens: number;
      findings: number;
    }
  | {
      /** A sub-agent's budget, written to the child's trace before it starts. */
      type: 'child_budget';
      runId: string;
      parentRunId: string;
      profile: string;
      thoroughness?: SubagentThoroughness;
      maxToolCalls: number;
      maxIterations: number;
      maxPromptTokens: number;
      /** Parent prompt tokens left (after other children's promises) when this one started. */
      parentRemaining?: number;
    };
