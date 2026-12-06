import { OpenAI } from 'openai';
import type { OllamaEndpoint } from '@agent/agent-models';

export const DEFAULT_CLOUD_BASE_URL = 'https://ollama.com/v1';
export const DEFAULT_LOCAL_BASE_URL = 'http://127.0.0.1:11434/v1';

/** How to reach Ollama. The host owns it; core never reads the environment for it. */
export type OllamaAccess = Readonly<{
  /** OpenAI-compatible URLs (ending in `/v1`). */
  cloudUrl: string;
  localUrl: string;
  /** The account key. Only ever sent to `cloudUrl`. */
  apiKey?: string;
}>;

let readAccess: () => OllamaAccess = () => ({ cloudUrl: DEFAULT_CLOUD_BASE_URL, localUrl: DEFAULT_LOCAL_BASE_URL });

/** Called by the host once. `read` runs on every use, so a key connected while the app runs applies at once. */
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

/** Strip OpenAI-compat `/v1` for native Ollama routes (`/api/tags`, `/api/show`). */
export function nativeOllamaBaseUrl(endpoint: OllamaEndpoint = 'cloud'): string {
  return baseUrl(endpoint)
    .replace(/\/v1\/?$/, '')
    .replace(/\/$/, '');
}

/** The Authorization header for that endpoint's native routes; empty without a key. */
export function ollamaAuthHeaders(endpoint: OllamaEndpoint): Record<string, string> {
  const key = keyFor(endpoint);
  return key ? { Authorization: `Bearer ${key}` } : {};
}

const clients = new Map<OllamaEndpoint, { baseURL: string; apiKey: string; client: OpenAI }>();

export function getClient(endpoint: OllamaEndpoint = 'cloud'): OpenAI {
  const baseURL = baseUrl(endpoint);
  const key = keyFor(endpoint);
  if (!key && baseURL === DEFAULT_CLOUD_BASE_URL) {
    throw new Error('Ollama is not connected. Add your Ollama key in Settings → Models.');
  }
  // The SDK requires a key; a local daemon ignores it.
  const apiKey = key ?? 'ollama';
  const cached = clients.get(endpoint);
  if (cached && cached.baseURL === baseURL && cached.apiKey === apiKey) return cached.client;
  const client = new OpenAI({ baseURL, apiKey });
  clients.set(endpoint, { baseURL, apiKey, client });
  return client;
}

/** What an HTTP status from Ollama Cloud says about the account, or null. 429 belongs to the capacity gate. */
function accountProblem(status: number | undefined): string | null {
  switch (status) {
    case 401:
      return 'Ollama did not accept the key: it is wrong, expired or was revoked. Connect again in Settings → Models.';
    case 402:
      return 'This Ollama account has no credit left. Add credit at ollama.com, or pick another model.';
    case 403:
      return 'This Ollama account is not allowed to use this model. Pick another model, or check your plan at ollama.com.';
    default:
      return null;
  }
}

/** A cloud account problem in words the user can act on; any other error as it is. */
export function explainOllamaError(error: unknown, endpoint: OllamaEndpoint): unknown {
  if (endpoint !== 'cloud' || !(error instanceof OpenAI.APIError)) return error;
  const text = accountProblem(error.status);
  return text ? new Error(text, { cause: error }) : error;
}
