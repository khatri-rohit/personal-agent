/** HTTP client to this home's already-running server and chat deep links. */
import { createAgentClient } from '@agent/agent-client';
import { serverOrigin, type OpenedFolder, type ServerInfo } from '@agent/agent-models';

import { apiToken } from './server-file';

/** A client of the home's running server, with the home's token. */
export function serverClient(server: ServerInfo) {
  const token = apiToken(server.agentHome);
  return createAgentClient({ baseUrl: serverOrigin(server), ...(token ? { token } : {}) });
}

/**
 * The page's address. `folder` is where the person ran the command: the page
 * opens on it, or on Home when it cannot be a workspace (`refused` says why).
 */
export async function pageLink(
  server: ServerInfo,
  folder: string | undefined,
  uiUrl: string | undefined,
): Promise<{ url: string; refused?: string }> {
  const origin = uiUrl ?? serverOrigin(server);
  if (folder === undefined) return { url: origin };
  const res = await serverClient(server).request('workspace.open', {
    init: { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: folder }) },
  });
  if (!res.ok) throw new Error(`The running server could not open this folder (${res.status}). Stop it and start again.`);
  const { workspaceRoot, refused } = (await res.json()) as OpenedFolder;
  return { url: `${origin}/#folder=${encodeURIComponent(workspaceRoot ?? '')}`, ...(refused ? { refused } : {}) };
}
