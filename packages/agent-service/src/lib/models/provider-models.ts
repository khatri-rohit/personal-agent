/**
 * What Ollama Cloud offers now, remembered so a run can ask without waiting.
 */

import { listModels } from '@agent/agent-core';
import { cloudModelId, type ListedModel } from '@agent/agent-models';

let known: { ids: ReadonlySet<string>; at: number } | null = null;
let refreshing = false;

const STALE_MS = 10 * 60_000;

export async function listProviderModels(): Promise<ListedModel[]> {
  const models = await listModels('cloud');
  known = { ids: new Set(models.map((model) => cloudModelId(model.id))), at: Date.now() };
  return models;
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
  return known === null || known.ids.has(cloudModelId(id));
}
