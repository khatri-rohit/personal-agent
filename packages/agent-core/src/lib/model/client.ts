/** How each provider is reached: its address, key and headers, one OpenAI client per provider, and what its refusals mean. */

import { OpenAI } from 'openai';
import {
  DEFAULT_CLOUD_BASE_URL,
  isOpenCode,
  nativeOllamaBaseUrl as nativeBase,
  PRODUCT,
  PROVIDER_NAMES,
  type OllamaId,
  type ProviderId,
} from '@agent/agent-models';

export { DEFAULT_CLOUD_BASE_URL };
export const DEFAULT_LOCAL_BASE_URL = 'http://127.0.0.1:11434/v1';

export type ProviderAccess = Readonly<{
  /** The OpenAI-compatible base URL. */
  url: string;
  apiKey?: string;
  /** What we call ourselves; without it, the SDK's name is sent. */
  userAgent?: string;
}>;

let readAccess: (provider: ProviderId) => ProviderAccess = (provider) => {
  if (isOpenCode(provider)) throw new Error(`${PROVIDER_NAMES[provider]} is not set up in this process.`);
  return { url: provider === 'local' ? DEFAULT_LOCAL_BASE_URL : DEFAULT_CLOUD_BASE_URL };
};

/** The host says, for each provider, where it is and which key it takes. Read again for every call: a key can change. */
export function configureProviders(read: (provider: ProviderId) => ProviderAccess): void {
  readAccess = read;
}

export function providerAccess(provider: ProviderId): ProviderAccess {
  return readAccess(provider);
}

export function nativeOllamaBaseUrl(provider: OllamaId = 'cloud'): string {
  return nativeBase(readAccess(provider).url);
}

export function ollamaAuthHeaders(provider: OllamaId): Record<string, string> {
  const { apiKey } = readAccess(provider);
  return apiKey ? { Authorization: `Bearer ${apiKey}` } : {};
}

const clients = new Map<ProviderId, { access: ProviderAccess; client: OpenAI }>();

/** The SDK keeps only the `error` of a refusal. OpenCode says beside it which limit was reached, so that is moved in. */
async function openCodeFetch(...args: Parameters<typeof fetch>): Promise<Response> {
  const response = await fetch(...args);
  if (response.ok) return response;
  const { status, statusText, headers } = response;
  let text = await response.text();
  try {
    const body = JSON.parse(text) as { error?: unknown; metadata?: unknown } | null;
    if (body?.metadata && body.error && typeof body.error === 'object')
      text = JSON.stringify({ ...body, error: { ...body.error, metadata: body.metadata } });
  } catch {}
  return new Response(text, { status, statusText, headers });
}

function sameAccess(a: ProviderAccess, b: ProviderAccess): boolean {
  return a.url === b.url && a.apiKey === b.apiKey && a.userAgent === b.userAgent;
}

function providerClient(provider: ProviderId): OpenAI {
  const access = readAccess(provider);
  const { url, apiKey } = access;
  if (!apiKey && (isOpenCode(provider) || (provider === 'cloud' && url === DEFAULT_CLOUD_BASE_URL)))
    throw new Error(notConnected(provider));
  const cached = clients.get(provider);
  if (cached && sameAccess(cached.access, access)) return cached.client;
  const client = new OpenAI({
    baseURL: url,
    apiKey: apiKey ?? 'ollama',
    ...(isOpenCode(provider) ? { fetch: openCodeFetch } : {}),
  });
  clients.set(provider, { access, client });
  return client;
}

export function notConnected(provider: ProviderId): string {
  return `${PROVIDER_NAMES[provider]} is not connected. Add your API key in Settings → Models and accounts, or run "${PRODUCT.command} auth login${isOpenCode(provider) ? ' opencode' : ''}".`;
}

/**
 * The client for one conversation. OpenCode routes and caches by a session id
 * and refuses Go requests without one, so every caller names its conversation:
 * the thread's id, for a title or a summary too.
 */
export function getClient(provider: ProviderId, conversationId: string): OpenAI {
  const client = providerClient(provider);
  if (!isOpenCode(provider)) return client;
  const { userAgent } = readAccess(provider);
  return client.withOptions({
    defaultHeaders: { ...(userAgent ? { 'User-Agent': userAgent } : {}), 'x-opencode-session': conversationId },
  });
}

function ollamaProblem(status: number | undefined): string | null {
  switch (status) {
    case 401:
      return 'Ollama did not accept the key: it is wrong, expired or was revoked. Connect again in Settings → Models and accounts.';
    case 402:
      return 'This Ollama account has no credit left. Add credit at ollama.com, or pick another model.';
    case 403:
      return 'This Ollama account is not allowed to use this model. Pick another model, or check your plan at ollama.com.';
    default:
      return null;
  }
}

/** A 403 has many causes there (plan ended, region, key permissions), so its own words are kept. */
function openCodeProblem(status: number | undefined, message: string): string | null {
  switch (status) {
    case 401:
      return 'OpenCode did not accept the key: it is wrong, expired or was revoked. Connect again in Settings → Models and accounts.';
    case 403:
      return `OpenCode refused this request: ${message} Check your plan, regions and key permissions at opencode.ai/console, or pick another model.`;
    default:
      return null;
  }
}

/** The provider's refusal in words the user can act on. The rest, and what the limit check needs, stays as it is. */
export function explainModelError(error: unknown, provider: ProviderId): unknown {
  if (provider === 'local' || !(error instanceof OpenAI.APIError)) return error;
  const text = isOpenCode(provider) ? openCodeProblem(error.status, error.message) : ollamaProblem(error.status);
  return text ? new Error(text, { cause: error }) : error;
}
