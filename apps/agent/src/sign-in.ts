import { createAgentClient } from '@agent/agent-client';
import { serverOrigin, type LoginCode, type ServerInfo } from '@agent/agent-models';

import { apiToken } from './server-file';

/** A client of the home's running server, with the home's token. */
export function serverClient(server: ServerInfo) {
  const token = apiToken(server.agentHome);
  return createAgentClient({ baseUrl: serverOrigin(server), ...(token ? { token } : {}) });
}

/**
 * The page's address with a one-time sign-in code. `folder` is where the
 * person ran the command: the page opens on it, or on Home when it cannot be
 * a workspace (`refused` says why).
 */
export async function signInLink(
  server: ServerInfo,
  folder: string | undefined,
  uiUrl: string | undefined,
): Promise<{ url: string; refused?: string }> {
  const res = await serverClient(server).request('login.code', {
    init: { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(folder ? { path: folder } : {}) },
  });
  if (!res.ok) throw new Error(`The running server refused a sign-in link (${res.status}). Stop it and start again.`);
  const { code, refused } = (await res.json()) as LoginCode;
  return { url: `${uiUrl ?? serverOrigin(server)}/#login=${code}`, ...(refused ? { refused } : {}) };
}
