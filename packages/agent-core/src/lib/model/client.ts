/**
 * Ollama OpenAI client wiring; the host supplies URLs and API key via configureOllama.
 */

import { OpenAI } from 'openai';
import type { OllamaEndpoint } from '@agent/agent-models';

export const DEFAULT_CLOUD_BASE_URL = 'https://ollama.com/v1';
export const DEFAULT_LOCAL_BASE_URL = 'http://127.0.0.1:11434/v1';

export type OllamaAccess = Readonly<{
  cloudUrl: string;
  localUrl: string;
  apiKey?: string;
}>;

let readAccess: () => OllamaAccess = () => ({ cloudUrl: DEFAULT_CLOUD_BASE_URL, localUrl: DEFAULT_LOCAL_BASE_URL });


export function configureOllama(read: () => OllamaAccess): void {
  readAccess = read;
}

function baseUrl(endpoint: OllamaEndpoint): string {
  const access = readAccess();
  return endpoint === 'local' ? access.localUrl : access.cloudUrl;
}

function keyFor(endpoint: OllamaEndpoint): string | undefined {
  return endpoint === 'cloud' ? readAccess().apiKey : undefined;
}


export function nativeOllamaBaseUrl(endpoint: OllamaEndpoint = 'cloud'): string {
  return baseUrl(endpoint)
    .replace(/\/v1\/?$/, '')
    .replace(/\/$/, '');
}


export function ollamaAuthHeaders(endpoint: OllamaEndpoint): Record<string, string> {
  const key = keyFor(endpoint);
  return key ? { Authorization: `Bearer ${key}` } : {};
}

const clients = new Map<OllamaEndpoint, { baseURL: string; apiKey: string; client: OpenAI }>();

export function getClient(endpoint: OllamaEndpoint = 'cloud'): OpenAI {
  const baseURL = baseUrl(endpoint);
  const key = keyFor(endpoint);
  if (!key && baseURL === DEFAULT_CLOUD_BASE_URL) {
    throw new Error('Ollama Cloud is not connected. Add your API key under + → Provider.');
  }
  
  const apiKey = key ?? 'ollama';
  const cached = clients.get(endpoint);
  if (cached && cached.baseURL === baseURL && cached.apiKey === apiKey) return cached.client;
  const client = new OpenAI({ baseURL, apiKey });
  clients.set(endpoint, { baseURL, apiKey, client });
  return client;
}


function accountProblem(status: number | undefined): string | null {
  switch (status) {
    case 401:
      return 'Ollama did not accept the key: it is wrong, expired or was revoked. Connect again under + → Provider.';
    case 402:
      return 'This Ollama account has no credit left. Add credit at ollama.com, or pick another model.';
    case 403:
      return 'This Ollama account is not allowed to use this model. Pick another model, or check your plan at ollama.com.';
    default:
      return null;
  }
}


export function explainOllamaError(error: unknown, endpoint: OllamaEndpoint): unknown {
  if (endpoint !== 'cloud' || !(error instanceof OpenAI.APIError)) return error;
  const text = accountProblem(error.status);
  return text ? new Error(text, { cause: error }) : error;
}
