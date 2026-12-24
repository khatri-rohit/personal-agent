/** HTTP client wrapper used by the eval trial runner. */
import { createAgentClient, type AgentClient } from '@agent/agent-client';
import {
  API_ROUTES,
  parseVersionInfo,
  type ApiRouteName,
  type LedgerResponse,
  type OllamaStatus,
  type StartRunRequest,
  type ThinkingValue,
  type ThreadLastRun,
  type UploadDraft,
  type VersionInfo,
} from '@agent/agent-models';

const POLL_MS = 2_000;

/**
 * The few API calls a trial needs (base `http://localhost:<port>/api/agent`).
 * Trials go through the real entry point (G2); nothing here calls the loop.
 */
export class ApiClient {
  private readonly client: AgentClient;

  constructor(
    private readonly base: string,
    token?: string,
    private readonly pollMs = POLL_MS,
  ) {
    this.client = createAgentClient({
      baseUrl: base,
      token,
      mounts: { agent: '' },
    });
  }

  private async json<T>(
    name: ApiRouteName,
    params?: Record<string, string>,
    body?: unknown,
  ): Promise<T> {
    const { method } = API_ROUTES[name];
    const route = this.client
      .url(name, params)
      .slice(this.base.replace(/\/+$/, '').length);
    const response = await this.client.request(name, {
      ...(params ? { params } : {}),
      init: {
        headers:
          body === undefined ? {} : { 'content-type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(60_000),
      },
    });
    const text = await response.text();
    if (!response.ok)
      throw new Error(
        `${method} ${route} → ${response.status}: ${text.slice(0, 300)}`,
      );
    return (text ? JSON.parse(text) : {}) as T;
  }

  createThread(input: {
    workspaceRoot?: string;
    model: string;
    title: string;
  }): Promise<{ id: string }> {
    return this.json('threads.create', undefined, {
      kind: input.workspaceRoot ? 'workspace' : 'home',
      ...input,
    });
  }

  async version(): Promise<VersionInfo | null> {
    return parseVersionInfo(await this.json('version'));
  }

  async reachable(): Promise<boolean> {
    return this.version().then(
      () => true,
      () => false,
    );
  }

  /** Whether the server can reach a cloud model. */
  async connected(): Promise<boolean> {
    const status = await this.json<OllamaStatus>('ollama.status');
    return status.cloud.connected;
  }

  startRun(input: {
    threadId: string;
    content: string;
    attachments?: UploadDraft[];
    model: string;
    posture: 'agent' | 'ask' | 'plan';
    thinking?: ThinkingValue;
  }): Promise<{ runId: string }> {
    const body: StartRunRequest = {
      threadId: input.threadId,
      message: {
        content: input.content,
        ...(input.attachments?.length
          ? { attachments: input.attachments }
          : {}),
      },
      model: input.model,
      posture: input.posture,
      ...(input.thinking !== undefined ? { thinking: input.thinking } : {}),
      webSearch: true,
      contextWindowMode: 'default',
    };
    return this.json('runs.start', undefined, body);
  }

  async cancelRun(runId: string): Promise<void> {
    await this.json('runs.cancel', { runId }).catch(() => undefined);
  }

  ledger(threadId: string): Promise<LedgerResponse> {
    return this.json('threads.ledger', { id: threadId });
  }

  async balance(): Promise<unknown | null> {
    try {
      return await this.json('usage.balance');
    } catch (error) {
      if (error instanceof Error && error.message.includes('→ 404'))
        return null;
      throw error;
    }
  }

  async settledLastRun(
    threadId: string,
    runId: string,
    timeoutMs: number,
  ): Promise<ThreadLastRun | null> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const ledger = await this.ledger(threadId);
      if (ledger.lastRun?.runId === runId) return ledger.lastRun;
      if (ledger.activeRun?.runId === runId) {
        for (const choice of ledger.activeRun.pendingChoices) {
          await this.json(
            'runs.choice',
            { runId },
            { choiceId: choice.choiceId, skipped: true },
          ).catch(() => undefined);
        }
      }
      if (Date.now() >= deadline) return null;
      await new Promise((resolve) => setTimeout(resolve, this.pollMs));
    }
  }
}
