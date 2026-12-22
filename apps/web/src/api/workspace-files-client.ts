import type { WorkspaceFileEntry, WorkspaceFiles } from '@agent/agent-models';
import { api } from './client';
import { query } from './query';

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
