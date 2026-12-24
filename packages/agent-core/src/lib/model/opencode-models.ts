/** The models OpenCode offers and what each can do, from its public list (`GET /v1/models`). */

import {
  classifyThinking,
  PROVIDER_NAMES,
  type ListedModel,
  type ModelConfig,
  type ModelPrice,
  type OpenCodeId,
  type ThinkingValue,
} from '@agent/agent-models';

import { providerAccess } from './client';

type Row = {
  id?: unknown;
  type?: unknown;
  recommended_api?: unknown;
  modalities?: { input?: unknown };
  capabilities?: {
    tools?: { supported?: unknown };
    reasoning?: { supported?: unknown; effort?: unknown; default?: { type?: unknown; value?: unknown } };
    temperature?: unknown;
  };
  limit?: { context?: unknown; input?: unknown };
  cost?: { text?: { input?: { price?: unknown; cache?: { read?: unknown } }; output?: { price?: unknown } } };
  go?: { training?: unknown; zdr?: unknown };
  api?: { 'chat-completions'?: { compatibility?: { reasoning_field?: unknown } } };
};

/** What the picker shows beside the facts a run needs. */
type Privacy = Pick<ListedModel, 'mayTrain' | 'keepsData'>;
type Catalog = { models: ReadonlyMap<string, ModelConfig>; privacy: ReadonlyMap<string, Privacy>; at: number };

const STALE_MS = 10 * 60_000;
const catalogs = new Map<string, Catalog>();
const loading = new Map<string, Promise<Catalog>>();

/** The address beside `/openai/v1`, where OpenCode's own endpoints are. */
export function openCodeRoot(url: string): string {
  return url.replace(/\/openai\/v1\/?$/, '');
}

function positive(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined;
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

function parsePrice(cost: Row['cost']): ModelPrice | undefined {
  const input = positive(cost?.text?.input?.price);
  const output = positive(cost?.text?.output?.price);
  if (input === undefined || output === undefined) return undefined;
  const read = cost?.text?.input?.cache?.read;
  // No cache price: a cached token costs what any other does.
  return { input, output, cachedInput: typeof read === 'number' && read >= 0 ? read : input };
}

/** `none` is how the list says thinking can be off. */
function thinkingValue(level: string): ThinkingValue {
  return level === 'none' ? false : level;
}

/**
 * One row as we can use it, or null. Left out: free chat models (they work
 * only in the OpenCode app), models without tools, and models OpenCode would
 * have to translate our requests for, since what that loses is not documented.
 */
function parseModel(row: Row): ModelConfig | null {
  const { id, capabilities, api } = row;
  if (typeof id !== 'string' || !id || row.type !== 'chat' || row.recommended_api !== 'chat-completions') return null;
  if (capabilities?.tools?.supported !== true) return null;
  const price = parsePrice(row.cost);
  if (!price) return null;
  const field = api?.['chat-completions']?.compatibility?.reasoning_field;
  if (field !== undefined && field !== 'reasoning_content') return null;

  const { reasoning } = capabilities;
  const thinks = reasoning?.supported === true;
  const levels = strings(reasoning?.effort).map(thinkingValue);
  const preset = reasoning?.default?.type === 'effort' ? reasoning.default.value : undefined;
  const supportsVision = strings(row.modalities?.input).some((type) => type.startsWith('image'));
  return {
    model: id,
    capabilities: ['completion', 'tools', ...(supportsVision ? ['vision'] : []), ...(thinks ? ['thinking'] : [])],
    contextLength: positive(row.limit?.input) ?? positive(row.limit?.context) ?? null,
    thinking: classifyThinking(
      thinks ? { values: levels, ...(typeof preset === 'string' ? { default: thinkingValue(preset) } : {}) } : undefined,
    ),
    supportsTools: true,
    supportsVision,
    ...(thinks && !levels.includes(false) ? { alwaysThinks: true as const } : {}),
    ...(capabilities.temperature === false ? { fixedTemperature: true as const } : {}),
    ...(field === 'reasoning_content' ? { reasoningField: field } : {}),
    price,
  };
}

async function fetchCatalog(provider: OpenCodeId): Promise<Catalog> {
  const name = PROVIDER_NAMES[provider];
  const { url, apiKey, userAgent } = providerAccess(provider);
  let response: Response;
  try {
    response = await fetch(`${openCodeRoot(url)}/v1/models`, {
      headers: {
        ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
        ...(userAgent ? { 'User-Agent': userAgent } : {}),
      },
      signal: AbortSignal.timeout(10_000),
    });
  } catch (cause) {
    throw new Error(`Could not reach ${name} at ${url}.`, { cause });
  }
  if (response.status === 401) throw new Error('OpenCode did not accept the key: it is wrong, expired or was revoked.');
  if (response.status === 403) throw new Error('This OpenCode key may not list models. Create one with the "Models only" permission.');
  const body = (await response.json().catch(() => null)) as { data?: unknown } | null;
  if (!response.ok || !Array.isArray(body?.data)) throw new Error(`${name} did not list its models (${response.status}).`);
  const models = new Map<string, ModelConfig>();
  const privacy = new Map<string, Privacy>();
  for (const row of body.data as Array<Row | null>) {
    const model = row && parseModel(row);
    if (!model) continue;
    models.set(model.model, model);
    privacy.set(model.model, {
      ...(row.go?.training === true ? { mayTrain: true } : {}),
      ...(row.go?.zdr === false ? { keepsData: true } : {}),
    });
  }
  return { models, privacy, at: Date.now() };
}

/** By address and key: another workspace may use other models. */
function catalogKey(provider: OpenCodeId): string {
  const { url, apiKey } = providerAccess(provider);
  return `${url} ${apiKey ?? ''}`;
}

/** Ask OpenCode now; callers at the same moment share one request. The last good list stays if this fails. */
function refresh(provider: OpenCodeId): Promise<Catalog> {
  const key = catalogKey(provider);
  const running = loading.get(key);
  if (running) return running;
  const request = fetchCatalog(provider)
    .then((catalog) => {
      catalogs.set(key, catalog);
      return catalog;
    })
    .finally(() => loading.delete(key));
  loading.set(key, request);
  return request;
}

export function peekOpenCodeModelConfig(model: string, provider: OpenCodeId): ModelConfig | undefined {
  return catalogs.get(catalogKey(provider))?.models.get(model);
}

/** One model's facts. Throws when OpenCode does not offer it, or no list could be read. */
export async function getOpenCodeModelConfig(model: string, provider: OpenCodeId): Promise<ModelConfig> {
  const known = peekOpenCodeModelConfig(model, provider);
  if (known) {
    if (Date.now() - catalogs.get(catalogKey(provider))!.at > STALE_MS) void refresh(provider).catch(() => undefined);
    return known;
  }
  const found = (await refresh(provider)).models.get(model);
  if (!found) throw new Error(`${PROVIDER_NAMES[provider]} does not offer ${model}. Pick another model.`);
  return found;
}

export async function listOpenCodeModels(provider: OpenCodeId): Promise<ListedModel[]> {
  const { models, privacy } = await refresh(provider);
  return [...models.values()]
    .map(({ model, contextLength, capabilities, price }): ListedModel => ({
      id: model,
      runsIn: 'cloud',
      size: null,
      contextLength,
      capabilities,
      ...(price ? { price } : {}),
      ...privacy.get(model),
    }))
    .sort((a, b) => a.id.localeCompare(b.id, 'en', { numeric: true }));
}
