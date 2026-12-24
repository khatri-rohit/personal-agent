import {
  normalizeRunPosture,
  type AgentEvent,
  type ApprovalAction,
  type ContextReport,
  type ContextWindowMode,
  type MemoryCaps,
  type MemoryFiles,
  type MemoryOp,
  type SentAttachment,
  type LocalFeatures,
  type ModelSettings,
  type OllamaBalance,
  type ProviderId,
  type ListedModel,
  type ModelConfig,
  type OllamaStatus,
  type OpenCodeStatus,
  type QueuedMessage,
  type RevertResult,
  type RunPosture,
  type StartRunRequest,
  type ThinkingValue,
  type UsagePeriod,
  type UsageSummary,
} from '@agent/agent-models';

import { api } from './client';

export type ComposerSkillHints = {
  requested?: string[];
};

export type ComposerOptions = {
  webSearch: boolean;
  /** Attach to the user's already-open Chrome or Edge. Default off. */
  browser: boolean;
  model: string;
  provider: ProviderId;
  /** Model-specific thinking: false / true / effort name from `/api/show`. */
  thinking?: ThinkingValue;
  /** Workspace-only Ask | Agent. Default agent. Ignored on Home. */
  posture?: RunPosture;
  skills?: ComposerSkillHints;
  /** 260k default window vs the model's full size. Persisted on the thread by /run. */
  contextWindowMode?: ContextWindowMode;
};

type PendingMessage = {
  content: string;
  webSearch?: boolean;
  browser?: boolean;
  model?: string;
  provider?: ProviderId;
  thinking?: ThinkingValue;
  posture?: RunPosture;
  attachments?: SentAttachment[];
  skills?: ComposerSkillHints;
  contextWindowMode?: ContextWindowMode;
};

let pendingMessage: { threadId: string; message: PendingMessage } | null = null;

/**
 * Hand the first message of a new chat from the home page to the chat page.
 * In memory: the browser's storage is too small for images and files.
 */
export function stashPendingMessage(
  threadId: string,
  message: PendingMessage,
): void {
  pendingMessage = { threadId, message };
}

/** The message handed over to this chat, once. Null when there is none. */
export function takePendingMessage(threadId: string): PendingMessage | null {
  if (pendingMessage?.threadId !== threadId) return null;
  const { message } = pendingMessage;
  pendingMessage = null;
  return message;
}

export async function startRun(
  threadId: string,
  options: {
    message?: { content: string; attachments?: SentAttachment[] };
    rewindThroughSeq?: number;
    /** With a rewind: put back the files the cut reply changed. */
    restoreFiles?: boolean;
    model?: string;
    provider?: ProviderId;
    webSearch?: boolean;
    browser?: boolean;
    thinking?: ThinkingValue;
    posture?: RunPosture;
    skills?: ComposerSkillHints;
    contextWindowMode?: ContextWindowMode;
  } = {},
): Promise<{ runId: string; restore?: RevertResult }> {
  const body: StartRunRequest = {
    threadId,
    message: options.message,
    rewindThroughSeq: options.rewindThroughSeq,
    ...(options.restoreFiles ? { restoreFiles: true } : {}),
    model: options.model,
    provider: options.provider,
    webSearch: options.webSearch,
    browser: options.browser,
    thinking: options.thinking,
    posture: normalizeRunPosture(options.posture),
    ...(options.skills ? { skills: options.skills } : {}),
    ...(options.contextWindowMode
      ? { contextWindowMode: options.contextWindowMode }
      : {}),
  };

  const res = await api.request('runs.start', { init: {
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  } });

  if (!res.ok) throw await failure(res, 'Failed to start run');

  const { runId, restore } = (await res.json()) as { runId: string; restore?: RevertResult };
  return { runId, ...(restore ? { restore } : {}) };
}

async function failure(res: Response, fallback: string): Promise<Error> {
  const body = (await res.json().catch(() => ({}))) as { error?: string };
  return new Error(body.error ?? `${fallback}: ${res.status}`);
}

/**
 * Queue a message on the host until the thread's run ends (it replaces one
 * already queued).
 */
export async function queueRun(
  threadId: string,
  request: Omit<NonNullable<Parameters<typeof startRun>[1]>, 'rewindThroughSeq' | 'restoreFiles'>,
): Promise<QueuedMessage> {
  const res = await api.request('threads.queue', {
    params: { id: threadId },
    init: {
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...request, posture: normalizeRunPosture(request.posture) }),
    },
  });
  if (!res.ok) throw await failure(res, 'Failed to queue the message');
  return ((await res.json()) as { queued: QueuedMessage }).queued;
}

export async function takeQueuedRun(threadId: string): Promise<void> {
  const res = await api.request('threads.takeQueued', { params: { id: threadId } });
  if (!res.ok) throw await failure(res, 'Failed to take the queued message back');
}

export async function sendQueuedRun(threadId: string, posture: RunPosture | undefined): Promise<void> {
  const res = await api.request('threads.sendQueued', {
    params: { id: threadId },
    init: {
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(posture ? { posture } : {}),
    },
  });
  if (!res.ok) throw await failure(res, 'Failed to send the queued message');
}

/**
 * Subscribe to a run's SSE event stream.
 * Replays events from fromSeq, then streams live events.
 *
 * Returns an unsubscribe function.
 */
export function subscribeRun(
  runId: string,
  fromSeq: number,
  onEvent: (event: AgentEvent) => void,
  onError?: (error: Error) => void,
): () => void {
  const stop = new AbortController();
  let cursor = fromSeq;
  let retries = 0;

  /** Reads one connection to its end. True = the run is over. */
  const read = async (): Promise<boolean> => {
    // Not EventSource: it cannot send the token.
    const res = await api.request('runs.events', { params: { runId }, query: `fromSeq=${cursor}`, init: { signal: stop.signal } });
    if (!res.ok || !res.body) throw new Error(`SSE failed: ${res.status}`);
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return false;
      buffer += value;
      const blocks = buffer.split('\n\n');
      buffer = blocks.pop() ?? '';
      for (const block of blocks) {
        const lines = block.split('\n');
        if (lines.includes('event: done')) return true;
        const data = lines.find((line) => line.startsWith('data: '))?.slice(6);
        if (!data) continue;
        retries = 0;
        try {
          const event = JSON.parse(data) as AgentEvent;
          if (typeof event.seq === 'number') cursor = Math.max(cursor, event.seq);
          onEvent(event);
          if (event.type === 'run.settled') return true;
        } catch (err) {
          onError?.(err instanceof Error ? err : new Error(String(err)));
        }
        if (stop.signal.aborted) return true;
      }
    }
  };

  void (async () => {
    while (!stop.signal.aborted) {
      const over = await read().catch(() => false);
      if (over || stop.signal.aborted) break;
      retries += 1;
      // A settled run answers with its end, so repeated failures mean the
      // server no longer knows the run (restarted): give up in ~7 s and let
      // the caller reconcile from the ledger.
      if (retries > 3) {
        onError?.(new Error('SSE connection lost'));
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, Math.min(1000 * 2 ** (retries - 1), 8000)));
    }
    stop.abort();
  })();

  return () => stop.abort();
}

export async function fetchModelConfig(
  model: string,
  endpoint: ProviderId = 'cloud',
): Promise<ModelConfig> {
  const params = new URLSearchParams({ model, endpoint });
  const res = await api.request('models.config', { query: params.toString() });
  if (!res.ok) throw await failure(res, 'Failed to load model config');
  return res.json() as Promise<ModelConfig>;
}

export async function fetchModels(provider: ProviderId): Promise<ListedModel[]> {
  const res = await api.request('models.list', { query: `endpoint=${provider}` });
  if (!res.ok) throw await failure(res, 'Failed to list models');
  return ((await res.json()) as { models: ListedModel[] }).models;
}

export async function fetchLocalFeatures(): Promise<LocalFeatures> {
  const res = await api.request('features', { init: { cache: 'no-store', signal: AbortSignal.timeout(5_000) } });
  if (!res.ok) throw new Error(`Failed to load features: ${res.status}`);
  return res.json() as Promise<LocalFeatures>;
}

async function ollamaRequest(
  route: 'ollama.status' | 'ollama.connect' | 'ollama.setLocal' | 'ollama.disconnect',
  init?: { headers: Record<string, string>; body: string },
): Promise<OllamaStatus> {
  const res = await api.request(route, init ? { init } : {});
  if (!res.ok) throw await failure(res, 'Ollama connection');
  return res.json() as Promise<OllamaStatus>;
}

export const fetchOllamaStatus = () => ollamaRequest('ollama.status');
/** The server checks the key with Ollama before saving it; the error says why it was refused. */
export const connectOllama = (key: string) =>
  ollamaRequest('ollama.connect', { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key }) });
/** The server checks that Ollama answers there before using the address. */
export const setLocalOllama = (url: string) =>
  ollamaRequest('ollama.setLocal', { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ url }) });
async function openCodeRequest(
  route: 'opencode.status' | 'opencode.connect' | 'opencode.disconnect',
  init?: { headers: Record<string, string>; body: string },
): Promise<OpenCodeStatus> {
  const res = await api.request(route, init ? { init } : {});
  if (!res.ok) throw await failure(res, 'OpenCode connection');
  return res.json() as Promise<OpenCodeStatus>;
}

export const fetchOpenCodeStatus = () => openCodeRequest('opencode.status');
/** The server checks the key with OpenCode, for free, before saving it. */
export const connectOpenCode = (key: string) =>
  openCodeRequest('opencode.connect', { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key }) });
export const disconnectOpenCode = () => openCodeRequest('opencode.disconnect');

export async function fetchUsageSummary(period: UsagePeriod): Promise<UsageSummary> {
  const res = await api.request('usage.summary', { query: `period=${period}` });
  if (!res.ok) throw await failure(res, 'Failed to load the usage');
  return res.json() as Promise<UsageSummary>;
}

export const disconnectOllama = () => ollamaRequest('ollama.disconnect');

type ModelSettingsView = {
  settings: ModelSettings;
};

export async function getModelSettings(): Promise<ModelSettingsView> {
  const res = await api.request('models.getSettings');
  if (!res.ok) throw await failure(res, 'Failed to load model settings');
  return res.json() as Promise<ModelSettingsView>;
}

/** Persist model-role picks. Invalid bodies are a 400 with `problems`. */
export async function putModelSettings(
  settings: ModelSettings,
): Promise<ModelSettingsView> {
  const res = await api.request('models.putSettings', { init: {
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(settings),
  } });
  if (!res.ok) {
    const body = (await res.json().catch(() => ({}))) as { error?: string; problems?: unknown };
    const problems = Array.isArray(body.problems) ? body.problems.join('; ') : '';
    throw new Error(problems || body.error || `Failed to save model settings: ${res.status}`);
  }
  return res.json() as Promise<ModelSettingsView>;
}

export async function fetchOllamaBalance(): Promise<OllamaBalance> {
  const res = await api.request('usage.balance');
  if (!res.ok) throw await failure(res, 'Failed to load balance');
  return res.json() as Promise<OllamaBalance>;
}

type ContextEstimateResponse = {
  estimatedPromptTokens: number;
  contextLength: number | null;
  source: 'estimate';
  contextReport: ContextReport;
};

/** Same assembleContext path as /run: host ledger + memory + optional draft. */
export async function fetchContextEstimate(options: {
  threadId?: string;
  draft?: string;
  attachments?: SentAttachment[];
  model?: string;
  provider?: ProviderId;
  webSearch?: boolean;
  browser?: boolean;
  posture?: RunPosture;
  skills?: ComposerSkillHints;
  contextWindowMode?: ContextWindowMode;
}): Promise<ContextEstimateResponse> {
  const res = await api.request('runs.estimate', { init: {
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      threadId: options.threadId,
      draft: options.draft,
      // The server does not need the text of an unsent file, and this is sent while the user types.
      attachments: options.attachments?.filter((item) => !('text' in item)),
      model: options.model,
      provider: options.provider,
      webSearch: options.webSearch,
      browser: options.browser,
      posture: normalizeRunPosture(options.posture),
      ...(options.skills ? { skills: options.skills } : {}),
      ...(options.contextWindowMode
        ? { contextWindowMode: options.contextWindowMode }
        : {}),
    }),
  } });
  if (!res.ok) throw await failure(res, 'Failed to estimate context');
  return res.json() as Promise<ContextEstimateResponse>;
}

type MemoryResponse = {
  files: MemoryFiles;
  ops: MemoryOp[];
  caps: MemoryCaps;
};

export async function fetchMemory(): Promise<MemoryResponse> {
  const res = await api.request('memory.get');
  if (!res.ok) throw await failure(res, 'Failed to load memory');
  return res.json() as Promise<MemoryResponse>;
}

export async function saveUserMemory(
  user: string,
  threadId?: string,
): Promise<MemoryOp> {
  const res = await api.request('memory.update', { init: {
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ user, threadId }),
  } });
  if (!res.ok) throw await failure(res, 'Failed to save profile');
  const { op } = (await res.json()) as { op: MemoryOp };
  return op;
}

export async function fetchPendingMemory(): Promise<MemoryOp[]> {
  const res = await api.request('memory.pending');
  if (!res.ok) throw await failure(res, 'Failed to load suggestions');
  const { ops } = (await res.json()) as { ops: MemoryOp[] };
  return ops;
}

export async function resolvePendingMemory(
  opId: string,
  decision: 'approve' | 'reject',
): Promise<MemoryOp> {
  const res = await api.request('memory.resolvePending', { params: { opId }, init: {
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ decision }),
  } });
  if (!res.ok) throw await failure(res, `Failed to ${decision} suggestion`);
  const { op } = (await res.json()) as { op: MemoryOp };
  return op;
}

export async function revertMemoryOp(opId: string): Promise<MemoryOp> {
  const res = await api.request('memory.revert', { init: {
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ opId }),
  } });
  if (!res.ok) throw await failure(res, 'Failed to revert memory');
  const { op } = (await res.json()) as { op: MemoryOp };
  return op;
}

/** False when the run is no longer active (it already ended). */
export async function cancelRun(runId: string): Promise<boolean> {
  const res = await api.request('runs.cancel', { params: { runId } });
  if (res.status === 404) return false;
  if (!res.ok) throw await failure(res, 'Failed to cancel run');
  return true;
}

export async function resolveChoice(
  runId: string,
  body:
    | { choiceId: string; skipped: true }
    | { choiceId: string; optionIds: string[]; text?: string },
): Promise<void> {
  const res = await api.request('runs.choice', { params: { runId }, init: {
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  } });
  if (!res.ok) throw await failure(res, 'Failed to resolve choice');
}

export async function resolveApproval(
  runId: string,
  approvalId: string,
  action: ApprovalAction,
): Promise<void> {
  const res = await api.request('runs.approval', { params: { runId }, init: {
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ approvalId, action }),
  } });
  if (!res.ok) throw await failure(res, 'Failed to resolve approval');
}
