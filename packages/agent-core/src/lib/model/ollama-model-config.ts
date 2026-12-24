/**
 * Ollama native APIs: POST /api/show (capabilities) and GET /api/tags (the models offered).
 * Chat still uses the OpenAI-compatible /v1 client.
 */

import {
  classifyThinking,
  type OllamaId,
  type ListedModel,
  type ModelConfig,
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

const configCache = new Map<string, ModelConfig>();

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

function cacheKey(provider: OllamaId, model: string): string {
  return `${nativeOllamaBaseUrl(provider)} ${model}`;
}

export function peekOllamaModelConfig(
  model: string,
  provider: OllamaId = 'cloud',
): ModelConfig | undefined {
  return configCache.get(cacheKey(provider, model));
}

export async function getOllamaModelConfig(
  model: string,
  provider: OllamaId = 'cloud',
): Promise<ModelConfig> {
  const key = cacheKey(provider, model);
  const hit = configCache.get(key);
  if (hit) return hit;

  const res = await fetch(`${nativeOllamaBaseUrl(provider)}/api/show`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...ollamaAuthHeaders(provider),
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
  const config: ModelConfig = {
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
  provider: OllamaId = 'local',
): Promise<number | null> {
  try {
    const res = await fetch(`${nativeOllamaBaseUrl(provider)}/api/ps`, {
      headers: { ...ollamaAuthHeaders(provider) },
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
  provider: OllamaId = 'local',
): Promise<ListedModel[]> {
  const url = nativeOllamaBaseUrl(provider);
  let res: Response;
  try {
    res = await fetch(`${url}/api/tags`, {
      headers: { ...ollamaAuthHeaders(provider) },
      signal: AbortSignal.timeout(10_000),
    });
  } catch (cause) {
    throw new Error(
      provider === 'local' ? `Ollama is not running at ${url}.` : `Could not reach Ollama at ${url}.`,
      { cause },
    );
  }
  const data = (await res.json().catch(() => ({}))) as TagsResponse;
  if (!res.ok || data.error) {
    throw new Error(`Ollama at ${url} did not list its models (${res.status}${data.error ? `: ${data.error}` : ''}).`);
  }
  const models = await Promise.all(parseTags(data, provider).map((model) => withDetails(model, provider)));
  return models.filter((model) => model.capabilities?.includes('completion') ?? true);
}

function parseTags(data: TagsResponse, provider: OllamaId): ListedModel[] {
  const models: ListedModel[] = [];
  for (const row of data.models ?? []) {
    const id = (row.name ?? row.model ?? '').trim();
    if (!id) continue;
    const runsIn = provider === 'cloud' || row.remote_model || row.remote_host ? 'cloud' : 'local';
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

async function withDetails(model: ListedModel, provider: OllamaId): Promise<ListedModel> {
  let timer: NodeJS.Timeout | undefined;
  const tooLate = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), DETAILS_WAIT_MS);
  });
  const config = await Promise.race([getOllamaModelConfig(model.id, provider).catch(() => null), tooLate]);
  clearTimeout(timer);
  if (!config) return model;
  return {
    ...model,
    contextLength: config.contextLength,
    capabilities: config.capabilities.length > 0 ? config.capabilities : model.capabilities,
  };
}
