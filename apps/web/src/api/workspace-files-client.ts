import type { WorkspaceFileEntry, WorkspaceFiles } from '@agent/agent-models';
import { api } from './client';

function query(params: Record<string, string | undefined>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value) search.set(key, value);
  }
  return search.toString();
}

export async function fetchWorkspaceFiles(input: {
  threadId?: string;
  workspaceRoot?: string;
}): Promise<WorkspaceFileEntry[]> {
  const res = await api.request('workspace.files', {
    query: query({
      threadId: input.threadId,
      workspaceRoot: input.workspaceRoot,
    }),
  });
  const body = (await res.json().catch(() => ({}))) as WorkspaceFiles & {
    error?: string;
  };
  if (!res.ok) {
    throw new Error(body.error ?? `Request failed: ${res.status}`);
  }
  return Array.isArray(body.files) ? body.files : [];
}
