/**
 * Internal execution trace (JSONL / eval), not AgentEvent. Schema version `v` bumps
 * when a field's meaning changes; optional fields do not bump.
 */
import type { ContextReportLayer, ContextWindowSource } from './context';
import type { HarnessFlags, HarnessVersion } from './flags';
import type { ProviderId } from './provider';
import type { RunUsage, TokenUsage } from './run';
import type { System1EffortTrace, System1RunReport } from './system1';
import type { SubagentReportStatus, SubagentStatus, SubagentThoroughness } from './subagent';
import type { TaskFinding, TaskPhase, TaskShape, TaskStateSnapshot } from './task-state';
import type { ToolStage } from './tool-context';

export type TraceMessageRef = {
  role: string;
  sha: string;
  chars: number;
  toolCallId?: string;
  toolCallIds?: string[];
};

export type TraceCallInput = {
  messages: TraceMessageRef[];
  tools: { sha: string; names: string[] } | null;
};

export const TRACE_SCHEMA_VERSION = 3;

export type TraceEvent =
  | {
      type: 'run_start';
      runId: string;
      model: string;
      /** Missing: Ollama. */
      provider?: ProviderId;
      threadId?: string;
      parentRunId?: string;
      depth?: number;
      mode?: string;
      posture?: string;
      windowTokens?: number;
      windowSource?: ContextWindowSource;
      occupiedTokens?: number;
      layers?: ContextReportLayer[];
      flags?: HarnessFlags;
      harnessVersion?: HarnessVersion;
      taskShape?: TaskShape;
    }
  | {
      type: 'stop_check';
      runId: string;
      iteration: number;
    }
  | {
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
      estimatedPromptTokens?: number;
      reasoningEffort?: string;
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
      usage?: TokenUsage;
      providerUsage?: Record<string, unknown>;
      durationMs?: number;
      usageEstimated?: boolean;
      final?: true;
      output?: { sha: string };
    }
  | {
      type: 'tool_start';
      runId: string;
      iteration: number;
      toolName: string;
      toolCallId?: string;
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
      resultChars?: number;
      outcome?: 'ok' | 'error';
      exitCode?: number;
      newPage?: true;
    }
  | {
      type: 'tool_error';
      runId: string;
      iteration: number;
      toolName: string;
      toolCallId?: string;
      error: string;
      /** The call was given up on while it ran, so it may still take effect. */
      unknown?: true;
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
      cancelled?: true;
    }
  | {
      type: 'memory_gate';
      runId: string;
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
      type: 'context_evicted';
      runId: string;
      iteration: number;
      evicted: number;
      beforeTokens: number;
      afterTokens: number;
      toolCallIds?: string[];
      reason?: 'superseded' | 'cold' | 'cited' | 'budget' | 'ephemeral';
    }
  | {
      type: 'context_compacted_inrun';
      runId: string;
      iteration: number;
      beforeTokens: number;
      afterTokens: number;
      toolCallIds?: string[];
      reason?: 'milestone' | 'residue' | 'hard_cap';
    }
  | {
      type: 'context_restored';
      runId: string;
      iteration: number;
      toolCallId: string;
      kind: 'exact' | 'overlap' | 'recall';
      path?: string;
    }
  | {
      type: 'skill_loaded';
      runId: string;
      iteration?: number;
      name: string;
      file?: string;
      section?: string;
      tokens: number;
      source: 'model' | 'pick' | 'profile';
      scope?: 'builtin' | 'user' | 'workspace';
    }
  | {
      type: 'skill_evicted';
      runId: string;
      iteration: number;
      name: string;
      residentIterations: number;
    }
  | {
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
      type: 'stall_nudge';
      runId: string;
      iteration: number;
      idleTokens: number;
      promptTokens: number;
      limitPromptTokens: number;
    }
  | {
      type: 'research_gate';
      runId: string;
      iteration: number;
      toolName: string;
      idleTokens: number;
    }
  | {
      type: 'tool_note';
      runId: string;
      iteration: number;
      toolName: string;
      note: 'read_creep' | 'web_slices' | 'serial_reads' | 'window_deferred';
      count: number;
    }
  | {
      type: 'system1_decision';
      runId: string;
      iteration: number;
      decision: System1EffortTrace;
    }
  | {
      type: 'system1_report';
      runId: string;
      report: System1RunReport;
    }
  | {
      type: 'task_phase';
      runId: string;
      iteration: number;
      from: TaskPhase;
      to: TaskPhase;
      cause: string;
    }
  | {
      type: 'task_state';
      runId: string;
      state: TaskStateSnapshot;
    }
  | {
      type: 'context_shape';
      runId: string;
      iteration: number;
      messages: number;
      promptTokens: number;
      residentToolTokens: number;
      residueTokens: number;
      prefixStableMessages: number;
      prefixStableTokens?: number;
      cardTokens?: number;
    }
  | {
      type: 'policy_decision';
      runId: string;
      iteration: number;
      kind:
        | 'card'
        | 'guard'
        | 'effort'
        | 'delegation'
        | 'finish'
        | 'boundary'
        | 'refusal'
        | 'approval';
      ids: string[];
      reason?: string;
      inputs?: Record<string, string | number | boolean>;
    }
  | {
      type: 'child_findings';
      runId: string;
      iteration: number;
      subRunId: string;
      findings: TaskFinding[];
      openQuestions: string[];
    }
  | {
      type: 'child_finish';
      runId: string;
      parentRunId: string;
      profile: string;
      status: SubagentStatus;
      reportStatus?: SubagentReportStatus;
      toolCalls: number;
      promptTokens: number;
      findings: number;
    }
  | {
      type: 'child_budget';
      runId: string;
      parentRunId: string;
      profile: string;
      thoroughness?: SubagentThoroughness;
      maxToolCalls: number;
      maxIterations: number;
      maxPromptTokens: number;
      parentRemaining?: number;
    };