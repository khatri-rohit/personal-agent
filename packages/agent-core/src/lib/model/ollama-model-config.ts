/**
 * Ollama native APIs: POST /api/show (capabilities) and GET /api/tags (the models offered).
 * Chat still uses the OpenAI-compatible /v1 client.
 */

import {
  classifyThinking,
  resolveReasoningEffort,
  type OllamaEndpoint,
  type OllamaListedModel,
  type OllamaModelConfig,
  type SideCallThinking,
  type ThinkingValue,
} from '@agent/agent-models';

import { nativeOllamaBaseUrl, ollamaAuthHeaders } from './client';

type ShowResponse = {
  error?: string;
  capabilities?: string[];
  thinking?: { values?: ThinkingValue[]; default?: ThinkingValue };
  model_info?: Record<string, unknown>;
};

type TagsResponse = {
  models?: Array<{
    name?: string;
    model?: string;
    size?: number;
    remote_model?: string;
    remote_host?: string;
    capabilities?: string[];
  }>;
  error?: string;
};

const configCache = new Map<string, OllamaModelConfig>();

function contextLength(
  modelInfo: Record<string, unknown> | undefined,
): number | null {
  if (!modelInfo) return null;
  for (const [key, value] of Object.entries(modelInfo)) {
    if (key.endsWith('.context_length') && typeof value === 'number') {
      return value;
    }
  }
  return null;
}


export { resolveReasoningEffort } from '@agent/agent-models';


function cacheKey(endpoint: OllamaEndpoint, model: string): string {
  return `${nativeOllamaBaseUrl(endpoint)} ${model}`;
}


export function sideCallReasoningEffort(
  cfg: OllamaModelConfig,
  thinking: SideCallThinking,
): string | undefined {
  if (thinking === 'off') {
    return cfg.thinking.values.includes(false)
      ? resolveReasoningEffort(cfg, false)
      : undefined;
  }
  return resolveReasoningEffort(cfg, thinking);
}


export function peekOllamaModelConfig(
  model: string,
  endpoint: OllamaEndpoint = 'cloud',
): OllamaModelConfig | undefined {
  return configCache.get(cacheKey(endpoint, model));
}

export async function getOllamaModelConfig(
  model: string,
  endpoint: OllamaEndpoint = 'cloud',
): Promise<OllamaModelConfig> {
  const key = cacheKey(endpoint, model);
  const hit = configCache.get(key);
  if (hit) return hit;

  const res = await fetch(`${nativeOllamaBaseUrl(endpoint)}/api/show`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...ollamaAuthHeaders(endpoint),
    },
    body: JSON.stringify({ model }),
    signal: AbortSignal.timeout(15_000),
  });

  const data = (await res.json().catch(() => ({}))) as ShowResponse;
  if (!res.ok) {
    throw new Error(
      `show failed: ${res.status} ${data.error ?? JSON.stringify(data)}`,
    );
  }
  if (data.error) throw new Error(data.error);

  const capabilities = data.capabilities ?? [];
  const config: OllamaModelConfig = {
    model,
    capabilities,
    contextLength: contextLength(data.model_info),
    thinking: classifyThinking(data.thinking),
    supportsTools: capabilities.includes('tools'),
    supportsVision: capabilities.includes('vision'),
  };
  configCache.set(key, config);
  return config;
}

function withTag(name: string): string {
  return name.includes(':') ? name : `${name}:latest`;
}

type PsResponse = {
  models?: Array<{ name?: string; model?: string; context_length?: number }>;
};


export async function getServedContextLength(
  model: string,
  endpoint: OllamaEndpoint = 'local',
): Promise<number | null> {
  try {
    const res = await fetch(`${nativeOllamaBaseUrl(endpoint)}/api/ps`, {
      headers: { ...ollamaAuthHeaders(endpoint) },
      signal: AbortSignal.timeout(3_000),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as PsResponse;
    
    const wanted = withTag(model);
    const loaded = data.models?.find(
      (row) => withTag(row.name ?? '') === wanted || withTag(row.model ?? '') === wanted,
    );
    const served = loaded?.context_length;
    return typeof served === 'number' && served > 0 ? served : null;
  } catch {
    return null;
  }
}

const DETAILS_WAIT_MS = 4_000;


export async function listOllamaModels(
  endpoint: OllamaEndpoint = 'local',
): Promise<OllamaListedModel[]> {
  const url = nativeOllamaBaseUrl(endpoint);
  let res: Response;
  try {
    res = await fetch(`${url}/api/tags`, {
      headers: { ...ollamaAuthHeaders(endpoint) },
      signal: AbortSignal.timeout(10_000),
    });
  } catch (cause) {
    throw new Error(
      endpoint === 'local' ? `Ollama is not running at ${url}.` : `Could not reach Ollama at ${url}.`,
      { cause },
    );
  }
  const data = (await res.json().catch(() => ({}))) as TagsResponse;
  if (!res.ok || data.error) {
    throw new Error(`Ollama at ${url} did not list its models (${res.status}${data.error ? `: ${data.error}` : ''}).`);
  }
  const models = await Promise.all(parseTags(data, endpoint).map((model) => withDetails(model, endpoint)));
  return models.filter((model) => model.capabilities?.includes('completion') ?? true);
}


function parseTags(data: TagsResponse, endpoint: OllamaEndpoint): OllamaListedModel[] {
  const models: OllamaListedModel[] = [];
  for (const row of data.models ?? []) {
    const id = (row.name ?? row.model ?? '').trim();
    if (!id) continue;
    const runsIn = endpoint === 'cloud' || row.remote_model || row.remote_host ? 'cloud' : 'local';
    models.push({
      id,
      runsIn,
      size: runsIn === 'local' && typeof row.size === 'number' ? row.size : null,
      contextLength: null,
      capabilities: Array.isArray(row.capabilities) ? row.capabilities : null,
    });
  }
  return models.sort(
    (a, b) => b.runsIn.localeCompare(a.runsIn) || a.id.localeCompare(b.id, 'en', { numeric: true }),
  );
}

async function withDetails(model: OllamaListedModel, endpoint: OllamaEndpoint): Promise<OllamaListedModel> {
  let timer: NodeJS.Timeout | undefined;
  const tooLate = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), DETAILS_WAIT_MS);
  });
  const config = await Promise.race([getOllamaModelConfig(model.id, endpoint).catch(() => null), tooLate]);
  clearTimeout(timer);
  if (!config) return model;
  return {
    ...model,
    contextLength: config.contextLength,
    
    capabilities: config.capabilities.length > 0 ? config.capabilities : model.capabilities,
  };
}
