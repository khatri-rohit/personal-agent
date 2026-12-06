import { getOllamaModelConfig, listOllamaModels } from '@agent/agent-core';
import type { OllamaListedModel } from '@agent/agent-models';

/** The models the connected provider offers, remembered to check saved picks against. */
let known: { ids: ReadonlySet<string>; at: number } | null = null;
let refreshing = false;

const STALE_MS = 10 * 60_000;

/** The same model is `glm-5.2` in the provider's list and `glm-5.2:cloud` elsewhere. */
function bareId(id: string): string {
  return id.replace(/:cloud$/, '');
}

export async function listProviderModels(): Promise<OllamaListedModel[]> {
  const models = await listOllamaModels('cloud');
  known = { ids: new Set(models.map((model) => bareId(model.id))), at: Date.now() };
  return models;
}

/** The list, each with whether it can call tools (one cached request per model; unknown = absent). */
export async function listProviderModelsWithTools(): Promise<OllamaListedModel[]> {
  const models = await listProviderModels();
  return Promise.all(
    models.map(async (model) => {
      try {
        return { ...model, supportsTools: (await getOllamaModelConfig(model.id, 'cloud')).supportsTools };
      } catch {
        return model;
      }
    }),
  );
}

/** False only when the provider's list is known and lacks this model. Never waits: it runs on the way to a run. */
export function providerOffers(id: string): boolean {
  if (!refreshing && (!known || Date.now() - known.at > STALE_MS)) {
    refreshing = true;
    void listProviderModels()
      .catch(() => undefined)
      .finally(() => {
        refreshing = false;
      });
  }
  return known === null || known.ids.has(bareId(id));
}
