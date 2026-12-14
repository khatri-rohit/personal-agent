import {
  normalizeRunPosture,
  occupiedFromUsage,
  type AgentEvent,
  type ApprovalKind,
  type ApprovalOption,
  type ChoiceOption,
  type ContextReport,
  type RunPosture,
  type Snapshot,
  type System1RunReport,
  type ThreadPlan,
  type ToolArtifact,
  type ToolOutcome,
} from '@agent/agent-models';
import { setContextAnchor } from './context-anchor';

/**
 * Ephemeral UI state derived from the event stream.
 * Durable chat state lives in the host ledger (agent-service); this reducer
 * exists only for the live run view. `persistChatEffects` keeps the
 * localStorage context anchor in sync with provider usage.
 */
export type ToolStatus = 'running' | 'done' | 'failed' | 'skipped';

/** A call that threw or did not do what was asked renders as failed; refused and skipped calls as skipped. */
export function toolStatusOf(outcome: ToolOutcome): ToolStatus {
  if (outcome === 'ok') return 'done';
  return outcome === 'failed' || outcome === 'error' ? 'failed' : 'skipped';
}

export type ToolActivity = {
  toolCallId: string;
  toolName: string;
  status: ToolStatus;
  /** Event seq — orders live tools against settled assistant snippets. */
  seq: number;
  durationMs?: number;
  argsPreview?: unknown;
  resultPreview?: unknown;
  /** Files the call stored for the user (a screenshot). */
  artifacts?: ToolArtifact[];
};

/** Host compaction activity for a turn (SSE or ledger hydrate). */
export type CompactionNotice = {
  runId: string | null;
  threadId: string;
  status: 'running' | 'done';
  throughSeq: number;
  brief: string;
  summary: string;
  createdAt: string;
};

/** Sub-agent delegation activity for a turn (SSE or ledger hydrate). */
export type SubagentActivity = {
  subRunId: string;
  subThreadId: string;
  profile: string;
  /** Resolved child model; unavailable on cards rebuilt from older ledger rows. */
  model?: string;
  task: string;
  status: 'running' | 'completed' | 'incomplete' | 'error' | 'cancelled';
  iterations?: number;
  toolCalls?: number;
  /** Last tool the running child finished (subrun.progress). */
  lastTool?: string;
  summary?: string;
  limitReason?: string;
  /** Child spend; prompt + completion tokens. */
  tokens?: number;
  /** Event seq — orders activity against settled assistant snippets. */
  seq: number;
};

export type AssistantSnippet = {
  messageId: string;
  content: string;
  /** Event seq — orders snippets against live tool activity. */
  seq: number;
};

export type ChatRunState = {
  runId: string;
  status: 'running' | 'completed' | 'incomplete' | 'error';
  model: string;
  /** Host-applied posture for this run (from run.started). */
  posture: RunPosture;
  streamingMessage: { id: string; content: string } | null;
  toolActivity: ToolActivity[];
  /** Sub-agent delegation cards for this run. */
  subagentActivity: SubagentActivity[];
  /** Assistant messages settled mid-run (assistant.completed), in event order. */
  assistantSnippets: AssistantSnippet[];
  lastSeq: number;
  /** Heuristic from run.started until provider usage arrives. */
  estimatedPromptTokens?: number;
  contextReport?: ContextReport;
  /** Last prompt tokens from turn.completed in this run. */
  occupiedTokens?: number;
  /** Prompt tokens spent so far this run, own + sub-agents. */
  runPromptTokens?: number;
  /** Run cap from run.started. */
  runPromptCap?: number;
  /** Server start time from run.started, for the live total-elapsed clock. */
  runStartedAt?: string;
  /** Some calls were charged from the local estimate (no provider usage). */
  runUsageEstimated?: boolean;
  /** True when occupiedTokens already includes the current streamingMessage. */
  occupiedCoversStream?: boolean;
};

export type LimitNotice = {
  runId: string;
  reason: string;
};

/** Build a limitNotice from an incomplete run, or undefined if the run completed. */
export function limitNoticeFromIncomplete(
  run: { runId: string; incomplete?: boolean; limitReason?: string } | null | undefined,
): LimitNotice | undefined {
  if (!run?.incomplete) return undefined;
  return { runId: run.runId, reason: run.limitReason ?? 'Run stopped early (incomplete).' };
}

/** System 1 fell back during a run; that run used its defaults for those decisions. */
export type System1Notice = {
  runId: string;
  report: System1RunReport;
};

export type PendingChoice = {
  choiceId: string;
  runId: string;
  question: string;
  options: ChoiceOption[];
};

/** A harness spawn approval waiting for the user's answer (not a model choice). */
export type PendingApproval = {
  approvalId: string;
  runId: string;
  command: string;
  kind: ApprovalKind;
  /** What triggered the ask — the prefix "always allow" graduates. */
  matchedRule?: string[];
  options: ApprovalOption[];
};

export type ChatState = {
  activeRun: ChatRunState | null;
  /** Survives run.completed so the compaction card can render after the turn. */
  compactionNotice: CompactionNotice | null;
  /** Last limit.hit / incomplete finish, until the next run. */
  limitNotice: LimitNotice | null;
  /** Last run's System 1 fallbacks, until the next run. */
  system1Notice: System1Notice | null;
  /** Thread plan. Live above the input while running; pinned as a chip
   *  under the anchor user message once the run settles. */
  plan: ThreadPlan | null;
  /** Live pauses; cleared on resolve / run end. */
  pendingChoices: PendingChoice[];
  /** Live harness approval prompts; cleared on resolve / run end. */
  pendingApprovals: PendingApproval[];
  /** Snippets from the just-settled run, kept until the ledger refetch
   *  lands so the response doesn't flash off→on at run.settled. */
  settledSnippets: AssistantSnippet[];
  /** Tool activity from the just-settled run, same lifetime as settledSnippets. */
  settledToolActivity: ToolActivity[];
};

export function initialChatState(): ChatState {
  return {
    activeRun: null,
    settledSnippets: [],
    settledToolActivity: [],
    compactionNotice: null,
    limitNotice: null,
    system1Notice: null,
    plan: null,
    pendingChoices: [],
    pendingApprovals: [],
  };
}

export function noticeFromSnapshot(
  snapshot: Snapshot,
  runId: string | null = null,
): CompactionNotice {
  return {
    runId,
    threadId: snapshot.threadId,
    status: 'done',
    throughSeq: snapshot.throughSeq,
    brief: snapshot.brief,
    summary: snapshot.summary,
    createdAt: snapshot.createdAt,
  };
}

/** True when the stream skipped seqs; recover from the ledger, not SSE. */
export function hasSseSeqGap(lastSeq: number, eventSeq: number): boolean {
  return eventSeq > lastSeq + 1;
}

/**
 * Pure AgentEvent → ChatState. Updates lastSeq so SSE can reconnect
 * without full replay.
 */
export function applyChatEvent(state: ChatState, event: AgentEvent): ChatState {
  const lastSeq = Math.max(state.activeRun?.lastSeq ?? 0, event.seq);

  switch (event.type) {
    case 'run.started': {
      return {
        activeRun: {
          runId: event.runId,
          status: 'running',
          model: event.model,
          posture: normalizeRunPosture(event.posture),
          streamingMessage: null,
          toolActivity: [],
          subagentActivity: [],
          assistantSnippets: [],
          lastSeq,
          ...(event.maxPromptTokens !== undefined
            ? { runPromptCap: event.maxPromptTokens }
            : {}),
          ...(event.startedAt ? { runStartedAt: event.startedAt } : {}),
          ...(event.estimatedPromptTokens !== undefined
            ? { estimatedPromptTokens: event.estimatedPromptTokens }
            : {}),
          ...(event.contextReport
            ? { contextReport: event.contextReport }
            : {}),
        },
        settledSnippets: [],
        settledToolActivity: [],
        compactionNotice: state.compactionNotice,
        limitNotice: null,
        system1Notice: null,
        plan: state.plan,
        pendingChoices: [],
        pendingApprovals: [],
      };
    }

    case 'assistant.started': {
      if (!state.activeRun) return state;
      return {
        ...state,
        activeRun: {
          ...state.activeRun,
          streamingMessage: { id: event.messageId, content: '' },
          occupiedCoversStream: false,
          lastSeq,
        },
      };
    }

    case 'assistant.delta': {
      if (!state.activeRun?.streamingMessage) return state;
      return {
        ...state,
        activeRun: {
          ...state.activeRun,
          streamingMessage: {
            ...state.activeRun.streamingMessage,
            content: state.activeRun.streamingMessage.content + event.delta,
          },
          lastSeq,
        },
      };
    }

    case 'assistant.completed': {
      if (!state.activeRun) return state;
      // Tool-only turns emit completed with empty content; nothing to settle.
      const snippet =
        event.content && event.content.trim().length > 0
          ? {
              messageId: event.messageId,
              content: event.content,
              seq: event.seq,
            }
          : null;
      return {
        ...state,
        activeRun: {
          ...state.activeRun,
          streamingMessage: null,
          ...(snippet
            ? {
                assistantSnippets: [
                  ...state.activeRun.assistantSnippets,
                  snippet,
                ],
              }
            : {}),
          lastSeq,
        },
      };
    }

    case 'tool.started': {
      if (!state.activeRun) return state;
      return {
        ...state,
        activeRun: {
          ...state.activeRun,
          toolActivity: [
            ...state.activeRun.toolActivity,
            {
              toolCallId: event.toolCallId,
              toolName: event.toolName,
              status: 'running',
              seq: event.seq,
              argsPreview: event.argsPreview,
            },
          ],
          lastSeq,
        },
      };
    }

    case 'tool.completed': {
      if (!state.activeRun) return state;
      const doneStatus = toolStatusOf(event.outcome);
      const existing = state.activeRun.toolActivity.some(
        (t) => t.toolCallId === event.toolCallId,
      );
      const toolActivity = existing
        ? state.activeRun.toolActivity.map((t) =>
            t.toolCallId === event.toolCallId
              ? {
                  ...t,
                  status: doneStatus,
                  durationMs: event.durationMs,
                  resultPreview: event.resultPreview,
                  ...(event.artifacts?.length
                    ? { artifacts: event.artifacts }
                    : {}),
                }
              : t,
          )
        : [
            ...state.activeRun.toolActivity,
            {
              toolCallId: event.toolCallId,
              toolName: event.toolName,
              status: doneStatus,
              seq: event.seq,
              durationMs: event.durationMs,
              resultPreview: event.resultPreview,
              ...(event.artifacts?.length
                ? { artifacts: event.artifacts }
                : {}),
            },
          ];
      return {
        ...state,
        activeRun: {
          ...state.activeRun,
          toolActivity,
          lastSeq,
        },
      };
    }

    case 'tool.failed': {
      if (!state.activeRun) return state;
      return {
        ...state,
        activeRun: {
          ...state.activeRun,
          toolActivity: state.activeRun.toolActivity.map((t) =>
            t.toolCallId === event.toolCallId ? { ...t, status: 'failed' } : t,
          ),
          lastSeq,
        },
      };
    }

    case 'context.compacting': {
      return {
        ...state,
        activeRun: state.activeRun
          ? { ...state.activeRun, lastSeq }
          : state.activeRun,
        compactionNotice: {
          runId: event.runId,
          threadId: event.threadId,
          status: 'running',
          throughSeq: state.compactionNotice?.throughSeq ?? 0,
          brief: state.compactionNotice?.brief ?? '',
          summary: state.compactionNotice?.summary ?? '',
          createdAt: state.compactionNotice?.createdAt ?? '',
        },
      };
    }

    case 'context.compacted': {
      return {
        ...state,
        activeRun: state.activeRun
          ? { ...state.activeRun, lastSeq }
          : state.activeRun,
        compactionNotice: {
          runId: event.runId,
          threadId: event.threadId,
          status: 'done',
          throughSeq: event.throughSeq,
          brief: event.brief,
          summary: event.summary,
          createdAt: event.createdAt,
        },
      };
    }

    case 'run.completed': {
      // Model loop done — keep activeRun until run.settled so compaction
      // can appear in the turn trail like a late tool step.
      if (!state.activeRun) return state;
      const incomplete = event.incomplete === true;
      const notice = limitNoticeFromIncomplete({
        runId: event.runId,
        incomplete,
        limitReason: event.limitReason,
      });
      return {
        ...state,
        ...(notice ? { limitNotice: notice } : {}),
        activeRun: {
          ...state.activeRun,
          status: incomplete ? 'incomplete' : 'completed',
          lastSeq,
        },
      };
    }

    case 'system1.report': {
      // Emitted after the loop returns (after run.completed / run.error),
      // so it must not depend on activeRun.
      return { ...state, system1Notice: { runId: event.runId, report: event.report } };
    }

    case 'run.settled': {
      // Don't null activeRun yet — the ledger refetch in settle() is async,
      // and nulling here would flash the streaming content off before the
      // committed messages land. Keep activeRun alive until settle() swaps
      // in the ledger. On the cancel path, run.error already nulled it.
      return { ...state, pendingChoices: [], pendingApprovals: [] };
    }

    case 'run.error': {
      return {
        activeRun: null,
        settledSnippets: state.activeRun?.assistantSnippets ?? [],
        settledToolActivity: state.activeRun?.toolActivity ?? [],
        compactionNotice: state.compactionNotice,
        limitNotice: state.limitNotice,
        system1Notice: state.system1Notice,
        plan: state.plan,
        pendingChoices: [],
        pendingApprovals: [],
      };
    }

    case 'plan.updated': {
      // Settle is the closing bracket: late plan writes after run end are
      // an SSE race, not new state.
      if (!state.activeRun) return state;
      return {
        ...state,
        plan: event.plan,
        activeRun: state.activeRun
          ? { ...state.activeRun, lastSeq }
          : state.activeRun,
      };
    }

    case 'turn.completed': {
      if (!state.activeRun) return state;
      const usage = event.usage;
      const occupied = usage ? occupiedFromUsage(usage) : undefined;
      return {
        ...state,
        activeRun: {
          ...state.activeRun,
          lastSeq,
          ...(occupied !== undefined
            ? {
                occupiedTokens: occupied,
                occupiedCoversStream: Boolean(
                  state.activeRun.streamingMessage?.content,
                ),
              }
            : {}),
          ...(event.contextReport
            ? { contextReport: event.contextReport }
            : {}),
          ...(event.maxPromptTokens !== undefined
            ? { runPromptCap: event.maxPromptTokens }
            : {}),
          ...(event.runUsage
            ? {
                runPromptTokens:
                  event.runUsage.own.promptTokens +
                  event.runUsage.children.promptTokens,
                runUsageEstimated:
                  event.runUsage.own.estimatedCalls +
                    event.runUsage.children.estimatedCalls >
                  0,
              }
            : {}),
        },
      };
    }

    case 'limit.hit': {
      if (!state.activeRun) {
        return {
          ...state,
          limitNotice: { runId: event.runId, reason: event.reason },
        };
      }
      return {
        ...state,
        limitNotice: { runId: event.runId, reason: event.reason },
        activeRun: {
          ...state.activeRun,
          lastSeq,
        },
      };
    }

    case 'choice.requested': {
      const next: PendingChoice = {
        choiceId: event.choiceId,
        runId: event.runId,
        question: event.question,
        options: event.options,
      };
      return {
        ...state,
        pendingChoices: [
          ...state.pendingChoices.filter(
            (item) => item.choiceId !== event.choiceId,
          ),
          next,
        ],
        activeRun: state.activeRun
          ? { ...state.activeRun, lastSeq }
          : state.activeRun,
      };
    }

    case 'choice.resolved': {
      return {
        ...state,
        pendingChoices: state.pendingChoices.filter(
          (item) => item.choiceId !== event.choiceId,
        ),
        activeRun: state.activeRun
          ? { ...state.activeRun, lastSeq }
          : state.activeRun,
      };
    }

    case 'approval.requested': {
      const next: PendingApproval = {
        approvalId: event.approvalId,
        runId: event.runId,
        command: event.command,
        kind: event.kind,
        ...(event.matchedRule ? { matchedRule: event.matchedRule } : {}),
        options: event.options,
      };
      return {
        ...state,
        pendingApprovals: [
          ...state.pendingApprovals.filter(
            (item) => item.approvalId !== event.approvalId,
          ),
          next,
        ],
        activeRun: state.activeRun
          ? { ...state.activeRun, lastSeq }
          : state.activeRun,
      };
    }

    case 'approval.resolved': {
      return {
        ...state,
        pendingApprovals: state.pendingApprovals.filter(
          (item) => item.approvalId !== event.approvalId,
        ),
        activeRun: state.activeRun
          ? { ...state.activeRun, lastSeq }
          : state.activeRun,
      };
    }

    case 'turn.started':
    case 'memory.updated': {
      if (!state.activeRun) return state;
      return {
        ...state,
        activeRun: {
          ...state.activeRun,
          lastSeq,
        },
      };
    }

    case 'subrun.started': {
      if (!state.activeRun) return state;
      const activity: SubagentActivity = {
        subRunId: event.subRunId,
        subThreadId: event.subThreadId,
        profile: event.profile,
        model: event.model,
        task: event.task,
        status: 'running',
        seq: lastSeq,
      };
      return {
        ...state,
        activeRun: {
          ...state.activeRun,
          subagentActivity: [
            ...state.activeRun.subagentActivity,
            activity,
          ],
          lastSeq,
        },
      };
    }

    case 'subrun.progress': {
      if (!state.activeRun) return state;
      return {
        ...state,
        activeRun: {
          ...state.activeRun,
          subagentActivity: state.activeRun.subagentActivity.map((item) =>
            item.subRunId === event.subRunId
              ? {
                  ...item,
                  toolCalls: event.toolCalls,
                  ...(event.lastTool ? { lastTool: event.lastTool } : {}),
                }
              : item,
          ),
          lastSeq,
        },
      };
    }

    case 'subrun.settled': {
      if (!state.activeRun) return state;
      const usage = event.usage;
      const tokens = usage
        ? usage.own.promptTokens +
          usage.own.completionTokens +
          usage.children.promptTokens +
          usage.children.completionTokens
        : undefined;
      return {
        ...state,
        activeRun: {
          ...state.activeRun,
          subagentActivity: state.activeRun.subagentActivity.map((item) =>
            item.subRunId === event.subRunId
              ? {
                  ...item,
                  subThreadId: event.subThreadId,
                  status: event.status,
                  iterations: event.iterations,
                  toolCalls: event.toolCalls,
                  summary: event.summary,
                  ...(event.limitReason ? { limitReason: event.limitReason } : {}),
                  ...(tokens !== undefined ? { tokens } : {}),
                }
              : item,
          ),
          lastSeq,
        },
      };
    }

    default: {
      // A new event type must be handled above (or ignored on purpose there).
      const unhandled: never = event;
      return unhandled;
    }
  }
}

/**
 * Durable side effects for events that mutate client-held chat state.
 * Only the context anchor (localStorage) survives — the ledger owns history.
 */
export async function persistChatEffects(
  prev: ChatState,
  event: AgentEvent,
  threadId: string,
): Promise<void> {
  if (event.type === 'turn.completed' && prev.activeRun) {
    const usage = event.usage;
    const occupied = usage ? occupiedFromUsage(usage) : undefined;
    if (occupied !== undefined) {
      const report = event.contextReport ?? prev.activeRun.contextReport;
      setContextAnchor(threadId, {
        occupiedTokens: occupied,
        model: prev.activeRun.model,
        measuredAt: new Date().toISOString(),
        ...(report
          ? {
              windowTokens: report.budget.windowTokens,
              layers: report.layers,
              reserve: report.budget.outputReserveTokens,
              ...(report.windowSource
                ? { windowSource: report.windowSource }
                : {}),
            }
          : {}),
      });
    }
  }
}
