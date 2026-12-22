/**
 * The Ollama HTTP boundary: the default cloud URL, the two base-URL shapes
 * (OpenAI-compatible `/v1` and native), and the two native reads (`/api/show`
 * capabilities, `/api/tags` models). Callers pass the base URL and key, so
 * nothing here reads the environment.
 */

import {
  classifyThinking,
  type OllamaModelConfig,
  type ThinkingValue,
} from './ollama-model.js';

export const DEFAULT_CLOUD_BASE_URL = 'https://ollama.com/v1';

/** An OpenAI-compatible base URL: the given one or the cloud default, no trailing slash. */
export function openAiBaseUrl(baseUrl?: string): string {
  return (baseUrl ?? DEFAULT_CLOUD_BASE_URL).replace(/\/$/, '');
}

/** The native Ollama base URL for the same host: the OpenAI `/v1` suffix removed. */
export function nativeOllamaBaseUrl(baseUrl?: string): string {
  return (baseUrl ?? DEFAULT_CLOUD_BASE_URL)
    .replace(/\/v1\/?$/, '')
    .replace(/\/$/, '');
}

export type OllamaHttp = {
  /** The OpenAI-compatible base URL; undefined uses the cloud default. */
  baseUrl?: string;
  apiKey?: string;
};

function authHeaders(apiKey: string | undefined): Record<string, string> {
  return apiKey ? { Authorization: `Bearer ${apiKey}` } : {};
}

type ShowPayload = {
  capabilities?: string[];
  thinking?: { values?: ThinkingValue[]; default?: ThinkingValue };
};

/** One model's capabilities (`POST /api/show`). Null when Ollama does not answer or refuses. */
export async function fetchOllamaModelConfig(
  http: OllamaHttp,
  model: string,
): Promise<OllamaModelConfig | null> {
  try {
    const res = await fetch(`${nativeOllamaBaseUrl(http.baseUrl)}/api/show`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...authHeaders(http.apiKey),
      },
      body: JSON.stringify({ model }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as ShowPayload;
    const capabilities = data.capabilities ?? [];
    return {
      model,
      capabilities,
      contextLength: null,
      thinking: classifyThinking(data.thinking),
      supportsTools: capabilities.includes('tools'),
      supportsVision: capabilities.includes('vision'),
    };
  } catch {
    return null;
  }
}

type TagsPayload = { models?: Array<{ name?: string; model?: string }> };

/** The model ids Ollama lists (`GET /api/tags`), trimmed and non-empty; [] when it does not answer. */
export async function fetchOllamaModelIds(http: OllamaHttp): Promise<string[]> {
  try {
    const res = await fetch(`${nativeOllamaBaseUrl(http.baseUrl)}/api/tags`, {
      headers: authHeaders(http.apiKey),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) return [];
    const data = (await res.json()) as TagsPayload;
    return (data.models ?? [])
      .map((row) => (row.name ?? row.model ?? '').trim())
      .filter(Boolean);
  } catch {
    return [];
  }
}
