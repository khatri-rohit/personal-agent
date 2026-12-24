import {
  parseSessionTrail,
  PRODUCT,
  type LedgerResponse,
  type RevertResult,
  type RunChanges,
  type SessionTrail,
  type ProviderId,
  type Thread,
  type ThreadDetail,
  type ThreadKind,
  type ThreadListResponse,
} from '@agent/agent-models';

import { api } from './client';

async function readError(res: Response, fallback: string): Promise<string> {
  const body = await res.json().catch(() => ({}));
  return (body as { error?: string }).error ?? fallback;
}

function requestFolder(body: { initialDir?: string; path?: string }): Promise<Response> {
  return api.request('workspace.pick', {
    init: { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) },
  });
}

/**
 * Opens a native folder dialog on the API host (where tools run).
 * Returns null if the user cancels.
 */
export async function pickWorkspaceFolder(
  initialDir?: string | null,
): Promise<string | null> {
  let res: Response;
  try {
    res = await requestFolder(initialDir?.trim() ? { initialDir: initialDir.trim() } : {});
    if (res.status === 500) {
      // No dialog can open there (a remote computer, a system without one).
      const typed = window.prompt('The folder dialog could not open. Type the full path of the folder:')?.trim();
      if (!typed) return null;
      res = await requestFolder({ path: typed });
    }
  } catch {
    throw new Error(
      `Cannot reach ${PRODUCT.title}. Is it still running in its terminal?`,
    );
  }
  if (res.status === 204) return null;
  if (!res.ok) {
    throw new Error(
      await readError(res, `Failed to pick folder: ${res.status}`),
    );
  }
  const body = (await res.json()) as { workspaceRoot?: string };
  return body.workspaceRoot?.trim() ? body.workspaceRoot : null;
}

/** Chat UI always sends `limit`. Omitting it on the host is the unpaged dump. */
type ListThreadsQuery = {
  limit: number;
  kind?: ThreadKind;
  workspaceRoot?: string;
  q?: string;
  cursor?: string;
  spaces?: boolean;
};

export async function listThreads(
  query: ListThreadsQuery,
): Promise<ThreadListResponse> {
  const params = new URLSearchParams();
  params.set('limit', String(query.limit));
  if (query.kind) params.set('kind', query.kind);
  if (query.workspaceRoot) params.set('workspaceRoot', query.workspaceRoot);
  if (query.q?.trim()) params.set('q', query.q.trim());
  if (query.cursor) params.set('cursor', query.cursor);
  if (query.spaces) params.set('spaces', 'true');
  const res = await api.request('threads.list', { query: params.toString() });
  if (!res.ok) {
    throw new Error(
      await readError(res, `Failed to list threads: ${res.status}`),
    );
  }
  return res.json() as Promise<ThreadListResponse>;
}

export async function createThread(
  title: string,
  model: string,
  options?: { provider?: ProviderId; kind?: ThreadKind; workspaceRoot?: string },
): Promise<Thread> {
  const res = await api.request('threads.create', { init: {
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      title,
      model,
      ...(options?.provider ? { provider: options.provider } : {}),
      ...(options?.kind ? { kind: options.kind } : {}),
      ...(options?.workspaceRoot
        ? { workspaceRoot: options.workspaceRoot }
        : {}),
    }),
  } });
  if (!res.ok) {
    throw new Error(
      await readError(res, `Failed to create thread: ${res.status}`),
    );
  }
  return res.json() as Promise<Thread>;
}

export async function fetchThread(id: string): Promise<ThreadDetail | undefined> {
  const res = await api.request('threads.get', { params: { id } });
  if (res.status === 404) return undefined;
  if (!res.ok) {
    throw new Error(
      await readError(res, `Failed to load thread: ${res.status}`),
    );
  }
  return res.json() as Promise<ThreadDetail>;
}

export async function patchThread(
  id: string,
  changes: {
    title?: string;
    model?: string;
    provider?: ProviderId;
    pinned?: boolean;
    kind?: ThreadKind;
    workspaceRoot?: string | null;
  },
): Promise<Thread> {
  const res = await api.request('threads.update', { params: { id }, init: {
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(changes),
  } });
  if (!res.ok) {
    throw new Error(
      await readError(res, `Failed to update thread: ${res.status}`),
    );
  }
  return res.json() as Promise<Thread>;
}

export async function deleteThread(id: string): Promise<void> {
  const res = await api.request('threads.delete', { params: { id } });
  if (!res.ok) {
    throw new Error(
      await readError(res, `Failed to delete thread: ${res.status}`),
    );
  }
}

export async function fetchLedger(threadId: string): Promise<LedgerResponse> {
  const res = await api.request('threads.ledger', { params: { id: threadId } });
  if (!res.ok) {
    throw new Error(
      await readError(res, `Failed to load ledger: ${res.status}`),
    );
  }
  return res.json() as Promise<LedgerResponse>;
}

/** The session card's read model. Parsed at the boundary; null on a bad body. */
export async function fetchSessionTrail(threadId: string): Promise<SessionTrail | null> {
  const res = await api.request('threads.session', { params: { id: threadId } });
  if (res.status === 404) return null;
  if (!res.ok) {
    throw new Error(
      await readError(res, `Failed to load session trail: ${res.status}`),
    );
  }
  return parseSessionTrail(await res.json());
}

function runIdsQuery(runIds: string[]): string {
  return encodeURIComponent(runIds.join(','));
}

export async function fetchRunChanges(threadId: string, runIds: string[]): Promise<RunChanges> {
  const res = await api.request('threads.changes', { params: { id: threadId }, query: `runIds=${runIdsQuery(runIds)}` });
  if (!res.ok) throw new Error(await readError(res, `Failed to load changes: ${res.status}`));
  return res.json() as Promise<RunChanges>;
}

export async function fetchRunFileDiff(
  threadId: string,
  runIds: string[],
  file: string,
): Promise<{ diff: string; truncated: boolean }> {
  const res = await api.request('threads.changeDiff', {
    params: { id: threadId },
    query: `runIds=${runIdsQuery(runIds)}&path=${encodeURIComponent(file)}`,
  });
  if (!res.ok) throw new Error(await readError(res, `Failed to load the diff: ${res.status}`));
  return res.json() as Promise<{ diff: string; truncated: boolean }>;
}

/** Where the browser downloads a file of the thread's folder from. */
export function workspaceFileUrl(threadId: string, file: string): string {
  return api.url('threads.file', { id: threadId }, `path=${encodeURIComponent(file)}`);
}

export async function undoRunChanges(threadId: string, runIds: string[]): Promise<RevertResult> {
  const res = await api.request('threads.undoChanges', { params: { id: threadId }, init: {
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ runIds }),
  } });
  if (!res.ok) throw new Error(await readError(res, `Undo failed: ${res.status}`));
  return res.json() as Promise<RevertResult>;
}

export function seqFromMessageId(id: string): number | undefined {
  const seq = Number(id.split('_').at(-1));
  return Number.isFinite(seq) ? seq : undefined;
}
