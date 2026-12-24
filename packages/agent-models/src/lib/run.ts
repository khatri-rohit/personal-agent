/**
 * Run identity, usage, chat wire shapes, workspace posture, and POST /run parsing.
 */
import type { ApprovalRequest } from './approval';
import { BROWSER_ACT_TOOLS } from './browser';
import type { ChoiceRequest } from './choice';
import { parseContextWindowMode, type ContextWindowMode } from './context';
import {
  parseMessageAttachments,
  type MessageAttachment,
  type PendingToolCall,
} from './message';
import type { ThinkingValue } from './model-config';
import { parseProviderId, PROVIDER_IDS, type ProviderId } from './provider';

export type RunStatus = 'running' | 'completed' | 'error' | 'interrupted';

export interface Run {
  id: string;
  threadId: string;
  triggerMessageId: string;
  status: RunStatus;
  iteration: number;
  toolCallCount: number;
  model: string;
  mode: string;
  startedAt: string;
  completedAt: string | null;
  error: string | null;
}

export interface TokenUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens?: number;
  cachedTokens?: number;
  /** Only from a provider that prices its replies (OpenCode). */
  cost?: ReportedCost;
}

/** What a provider says a reply cost. Charged is 0 when a plan covers it; list is its price all the same. */
export interface ReportedCost {
  chargedUsd: number;
  listUsd: number;
}

/** A sum of what is known; missing only when nothing is. */
export function addKnown(a: number | undefined, b: number | undefined): number | undefined {
  return a === undefined && b === undefined ? undefined : (a ?? 0) + (b ?? 0);
}

export function addCost(a: ReportedCost | undefined, b: ReportedCost | undefined): ReportedCost | undefined {
  if (!a || !b) return a ?? b;
  return { chargedUsd: a.chargedUsd + b.chargedUsd, listUsd: a.listUsd + b.listUsd };
}

export interface RunUsage {
  own: UsageTotals;
  children: UsageTotals;
}

export interface UsageTotals {
  promptTokens: number;
  completionTokens: number;
  calls: number;
  estimatedCalls: number;
  /** Of the prompt tokens; missing when no reply said. */
  cachedTokens?: number;
  /** The reported costs added up; missing when no reply had one. */
  cost?: ReportedCost;
}

export function emptyRunUsage(): RunUsage {
  return {
    own: { promptTokens: 0, completionTokens: 0, calls: 0, estimatedCalls: 0 },
    children: { promptTokens: 0, completionTokens: 0, calls: 0, estimatedCalls: 0 },
  };
}

export function totalRunUsage(usage: RunUsage): UsageTotals {
  const cost = addCost(usage.own.cost, usage.children.cost);
  const cachedTokens = addKnown(usage.own.cachedTokens, usage.children.cachedTokens);
  return {
    promptTokens: usage.own.promptTokens + usage.children.promptTokens,
    completionTokens:
      usage.own.completionTokens + usage.children.completionTokens,
    calls: usage.own.calls + usage.children.calls,
    estimatedCalls: usage.own.estimatedCalls + usage.children.estimatedCalls,
    ...(cachedTokens !== undefined ? { cachedTokens } : {}),
    ...(cost ? { cost } : {}),
  };
}

export interface ModelTurn {
  content: string;
  toolCalls: PendingToolCall[];
  /** Kept only when the model must get it back. */
  reasoning?: string;
  finishReason: string | null;
  usage?: TokenUsage;
  providerUsage?: Record<string, unknown>;
}

export type ChatContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } };

export type ChatMessage =
  | { role: 'system'; content: string }
  | { role: 'user'; content: string | ChatContentPart[] }
  | {
      role: 'assistant';
      content: string | null;
      tool_calls?: PendingToolCall[];
    }
  | { role: 'tool'; tool_call_id: string; content: string };

export type RunPosture = 'ask' | 'plan' | 'agent';

export const ASK_STRIPPED_TOOLS = [
  'edit_file',
  'run_terminal',
  ...BROWSER_ACT_TOOLS,
] as const;

export function isAskStrippedTool(name: string): boolean {
  return (ASK_STRIPPED_TOOLS as readonly string[]).includes(name);
}

export function isReadOnlyPosture(posture: RunPosture): boolean {
  return posture !== 'agent';
}

export function normalizeRunPosture(value: unknown): RunPosture {
  if (typeof value !== 'string') return 'agent';
  const posture = value.trim().toLowerCase();
  return posture === 'ask' || posture === 'plan' ? posture : 'agent';
}

export function applyPostureToTools(
  toolNames: string[],
  posture: RunPosture,
): string[] {
  if (!isReadOnlyPosture(posture)) return toolNames;
  return toolNames.filter((name) => !isAskStrippedTool(name));
}

export type ActiveRun = {
  runId: string;
  model: string;
  posture: RunPosture;
  startedAt: string;
  pendingChoices: (ChoiceRequest & { choiceId: string })[];
  pendingApprovals: (ApprovalRequest & { approvalId: string })[];
};

export type StartRunRequest = {
  threadId: string;
  message?: {
    content: string;
    attachments?: MessageAttachment[];
  };
  rewindThroughSeq?: number;
  restoreFiles?: boolean;
  model?: string;
  /** Without one: the thread's provider, else Ollama Cloud. */
  provider?: ProviderId;
  webSearch?: boolean;
  browser?: boolean;
  thinking?: ThinkingValue;
  posture?: RunPosture;
  skills?: {
    requested?: string[];
  };
  contextWindowMode?: ContextWindowMode;
};

const isOptional = (value: unknown, type: 'string' | 'boolean') =>
  value === undefined || typeof value === type;

export function parseStartRunRequest(raw: unknown): StartRunRequest | string {
  if (!raw || typeof raw !== 'object') return 'request body must be an object';
  const body = raw as Record<string, unknown>;
  if (typeof body.threadId !== 'string' || !body.threadId) {
    return 'threadId is required';
  }
  const run = parseRunOptions(body);
  return typeof run === 'string' ? run : { threadId: body.threadId, ...run };
}

/** The provider a body names; `local` is how it was said before there were more than two. Null = unknown. */
function providerOf(body: Record<string, unknown>): ProviderId | undefined | null {
  if (body.provider !== undefined) return parseProviderId(body.provider) ?? null;
  if (body.local === undefined) return undefined;
  return body.local === true ? 'local' : 'cloud';
}

export function parseRunOptions(body: Record<string, unknown>): Omit<StartRunRequest, 'threadId'> | string {
  if (
    !isOptional(body.model, 'string') ||
    !isOptional(body.local, 'boolean') ||
    !isOptional(body.webSearch, 'boolean') ||
    !isOptional(body.browser, 'boolean') ||
    !isOptional(body.restoreFiles, 'boolean')
  ) {
    return 'model must be a string; local, webSearch, browser and restoreFiles must be booleans';
  }
  const provider = providerOf(body);
  if (provider === null) return `provider must be one of: ${PROVIDER_IDS.join(', ')}`;
  if (
    body.thinking !== undefined &&
    typeof body.thinking !== 'boolean' &&
    typeof body.thinking !== 'string'
  ) {
    return 'thinking must be a boolean or a string';
  }
  if (
    body.rewindThroughSeq !== undefined &&
    !(Number.isInteger(body.rewindThroughSeq) && (body.rewindThroughSeq as number) >= 0)
  ) {
    return 'rewindThroughSeq must be a non-negative integer';
  }
  const requested = (body.skills as { requested?: unknown } | undefined)?.requested;
  if (
    requested !== undefined &&
    !(Array.isArray(requested) && requested.every((name) => typeof name === 'string'))
  ) {
    return 'skills.requested must be a string array';
  }

  let message: StartRunRequest['message'];
  if (body.message !== undefined) {
    const sent = body.message as { content?: unknown; attachments?: unknown } | null;
    if (!sent || typeof sent.content !== 'string') {
      return 'message.content must be a string';
    }
    const attachments = parseMessageAttachments(sent.attachments);
    if (typeof attachments === 'string') return attachments;
    message = {
      content: sent.content,
      ...(attachments.length > 0 ? { attachments } : {}),
    };
  }

  const contextWindowMode = parseContextWindowMode(body.contextWindowMode);
  return {
    ...(message ? { message } : {}),
    ...(body.rewindThroughSeq !== undefined
      ? { rewindThroughSeq: body.rewindThroughSeq as number }
      : {}),
    ...(body.restoreFiles === true ? { restoreFiles: true } : {}),
    ...(body.model !== undefined ? { model: body.model as string } : {}),
    ...(provider ? { provider } : {}),
    ...(body.webSearch !== undefined ? { webSearch: body.webSearch as boolean } : {}),
    ...(body.browser !== undefined ? { browser: body.browser as boolean } : {}),
    ...(body.thinking !== undefined ? { thinking: body.thinking as ThinkingValue } : {}),
    posture: normalizeRunPosture(body.posture),
    ...(requested ? { skills: { requested: requested as string[] } } : {}),
    ...(contextWindowMode ? { contextWindowMode } : {}),
  };
}

/** Body of a context estimate: run options, an optional thread, and the unsent draft. */
export type RunDraft = {
  threadId?: string;
  draft?: string;
  attachments?: MessageAttachment[];
  model?: string;
  /** Without one: the thread's provider, else Ollama Cloud. */
  provider?: ProviderId;
  webSearch?: boolean;
  browser?: boolean;
  thinking?: ThinkingValue;
  posture: RunPosture;
  skills?: { requested?: string[] };
  contextWindowMode?: ContextWindowMode;
};

/**
 * Parse a `POST /context/estimate` body. It takes the same run options as
 * `parseStartRunRequest` plus an unsent draft; a missing thread means the
 * estimate is for a new chat.
 */
export function parseRunDraft(raw: unknown): RunDraft | string {
  if (raw === undefined || raw === null) return { posture: 'agent' };
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    return 'request body must be an object';
  }
  const body = raw as Record<string, unknown>;
  const run = parseRunOptions(body);
  if (typeof run === 'string') return run;
  const attachments = parseMessageAttachments(body.attachments);
  if (typeof attachments === 'string') return attachments;
  const threadId =
    typeof body.threadId === 'string' && body.threadId.trim()
      ? body.threadId.trim()
      : undefined;
  return {
    posture: run.posture ?? 'agent',
    ...(threadId !== undefined ? { threadId } : {}),
    ...(typeof body.draft === 'string' ? { draft: body.draft } : {}),
    ...(attachments.length > 0 ? { attachments } : {}),
    ...(run.model !== undefined ? { model: run.model } : {}),
    ...(run.provider !== undefined ? { provider: run.provider } : {}),
    ...(run.webSearch !== undefined ? { webSearch: run.webSearch } : {}),
    ...(run.browser !== undefined ? { browser: run.browser } : {}),
    ...(run.thinking !== undefined ? { thinking: run.thinking } : {}),
    ...(run.skills !== undefined ? { skills: run.skills } : {}),
    ...(run.contextWindowMode !== undefined
      ? { contextWindowMode: run.contextWindowMode }
      : {}),
  };
}
