/**
 * AGENT_HOME/server.json: discover the listening agent process (verify it still answers).
 */

export const SERVER_FILE = 'server.json';

export type ServerInfo = {
  pid: number;
  host: string;
  port: number;
  agentHome: string;
  startedAt: string;
};

export function serverOrigin(info: Pick<ServerInfo, 'host' | 'port'>): string {
  const host = info.host.includes(':') && !info.host.startsWith('[') ? `[${info.host}]` : info.host;
  return `http://${host}:${info.port}`;
}

export function parseServerInfo(raw: unknown): ServerInfo | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const value = raw as Record<string, unknown>;
  const { pid, host, port, agentHome, startedAt } = value;
  if (
    typeof pid !== 'number' ||
    typeof host !== 'string' ||
    typeof port !== 'number' ||
    !Number.isInteger(port) ||
    port <= 0 ||
    typeof agentHome !== 'string' ||
    typeof startedAt !== 'string'
  ) {
    return null;
  }
  return { pid, host, port, agentHome, startedAt };
}
