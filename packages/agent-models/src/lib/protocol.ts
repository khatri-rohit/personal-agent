/**
 * HTTP route table shared by host and agent-client. Bump PROTOCOL_VERSION on
 * breaking path, method, or payload changes.
 */

import type { HarnessVersion } from './flags';

export const PROTOCOL_VERSION = 9;

export const API_MOUNTS = {
  agent: '/api/agent',
  voice: '/api/voice',
} as const;
export type ApiMount = keyof typeof API_MOUNTS;

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';

export type ApiRoute = Readonly<{ method: HttpMethod; mount: ApiMount; path: string }>;

const agent = (method: HttpMethod, path: string): ApiRoute => ({ method, mount: 'agent', path });
const voice = (method: HttpMethod, path: string): ApiRoute => ({ method, mount: 'voice', path });

export const API_ROUTES = {
  version: agent('GET', '/version'),
  'server.stop': agent('POST', '/server/stop'),

  'workspace.list': agent('GET', '/workspace'),
  'workspace.open': agent('POST', '/workspace/open'),
  'workspace.pick': agent('POST', '/workspace/pick'),
  'workspace.files': agent('GET', '/workspace/files'),
  'threads.list': agent('GET', '/threads'),
  'threads.create': agent('POST', '/threads'),
  'threads.get': agent('GET', '/threads/:id'),
  'threads.update': agent('PATCH', '/threads/:id'),
  'threads.delete': agent('DELETE', '/threads/:id'),
  'threads.ledger': agent('GET', '/threads/:id/ledger'),
  'threads.artifact': agent('GET', '/threads/:id/artifacts/:name'),
  'threads.session': agent('GET', '/threads/:id/session'),
  'threads.file': agent('GET', '/threads/:id/file'),
  'threads.changes': agent('GET', '/threads/:id/changes'),
  'threads.changeDiff': agent('GET', '/threads/:id/changes/diff'),
  'threads.undoChanges': agent('POST', '/threads/:id/changes/undo'),
  'threads.queue': agent('PUT', '/threads/:id/queue'),
  'threads.takeQueued': agent('DELETE', '/threads/:id/queue'),
  'threads.sendQueued': agent('POST', '/threads/:id/queue/send'),

  'runs.start': agent('POST', '/run'),
  'runs.estimate': agent('POST', '/context/estimate'),
  'runs.cancel': agent('POST', '/run/:runId/cancel'),
  'runs.choice': agent('POST', '/run/:runId/choice'),
  'runs.approval': agent('POST', '/run/:runId/approval'),
  'runs.events': agent('GET', '/run/:runId/events'),

  'memory.get': agent('GET', '/memory'),
  'memory.update': agent('PATCH', '/memory'),
  'memory.revert': agent('POST', '/memory/revert'),
  'memory.pending': agent('GET', '/memory/pending'),
  'memory.resolvePending': agent('POST', '/memory/pending/:opId'),

  features: agent('GET', '/features'),
  'ollama.status': agent('GET', '/ollama'),
  'ollama.connect': agent('PUT', '/ollama'),
  'ollama.disconnect': agent('DELETE', '/ollama'),
  'ollama.setLocal': agent('PUT', '/ollama/local'),
  'opencode.status': agent('GET', '/opencode'),
  'opencode.connect': agent('PUT', '/opencode'),
  'opencode.disconnect': agent('DELETE', '/opencode'),
  'usage.balance': agent('GET', '/usage/balance'),
  'usage.summary': agent('GET', '/usage/summary'),
  'models.config': agent('GET', '/models/config'),
  'models.getSettings': agent('GET', '/models/settings'),
  'models.putSettings': agent('PUT', '/models/settings'),
  'models.list': agent('GET', '/models'),

  'skills.list': agent('GET', '/skills'),
  'skills.create': agent('POST', '/skills/create'),
  'skills.get': agent('GET', '/skills/:folder'),
  'skills.delete': agent('DELETE', '/skills/:folder'),

  'voice.transcribe': voice('POST', '/transcribe'),
  'voice.speak': voice('POST', '/speak'),
} as const satisfies Record<string, ApiRoute>;

export type ApiRouteName = keyof typeof API_ROUTES;

export type VersionInfo = {
  harnessVersion: HarnessVersion | null;
  agentHome: string;
  productVersion?: string | null;
  protocolVersion?: number;
};

export type ChosenFolders = { roots: string[] };

export type OpenedFolder = { workspaceRoot: string | null; refused?: string };

export type WorkspaceFileEntry = {
  path: string;
  name: string;
  kind: 'file' | 'folder';
};

export type WorkspaceFiles = { files: WorkspaceFileEntry[] };

function parseHarnessVersion(raw: unknown): HarnessVersion | null {
  if (!raw || typeof raw !== 'object') return null;
  const { sha, dirty } = raw as Record<string, unknown>;
  if (typeof sha !== 'string' || !(dirty === null || typeof dirty === 'string')) return null;
  return { sha, dirty };
}

export function parseVersionInfo(raw: unknown): VersionInfo | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  if (typeof value.agentHome !== 'string') return null;
  return {
    harnessVersion: parseHarnessVersion(value.harnessVersion),
    agentHome: value.agentHome,
    ...(typeof value.productVersion === 'string' ? { productVersion: value.productVersion } : {}),
    ...(typeof value.protocolVersion === 'number' ? { protocolVersion: value.protocolVersion } : {}),
  };
}
