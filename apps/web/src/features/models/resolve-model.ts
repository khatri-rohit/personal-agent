import { cloudModelId, type OllamaEndpoint, type OllamaListedModel } from '@agent/agent-models';

/** Used until the person picks a model. */
export const DEFAULT_CLOUD_MODEL = 'glm-5.2';

/**
 * The model a send really uses: the one wanted, in the name its provider
 * lists it by.
 *
 * - Cloud: one the provider does not list is kept, so a run never moves to a
 *   model the person did not choose; Ollama says so if it is gone.
 * - Local: one that is not installed (a cloud thread opened in local mode)
 *   gives way to the last one used, else one that runs on that machine.
 */
export function resolveModel(input: {
  provider: OllamaEndpoint;
  wanted: string;
  /** The provider's models; null until they are known. */
  models: readonly OllamaListedModel[] | null;
  lastLocal: string;
}): string {
  const { provider, models } = input;
  const wanted = input.wanted.trim();
  if (provider === 'cloud') {
    const id = wanted || DEFAULT_CLOUD_MODEL;
    if (!models || models.some((model) => model.id === id)) return id;
    return models.find((model) => cloudModelId(model.id) === cloudModelId(id))?.id ?? id;
  }
  if (!models) return wanted;
  for (const id of [wanted, input.lastLocal]) {
    if (models.some((model) => model.id === id)) return id;
  }
  const here = models.filter((model) => model.runsIn === 'local');
  return (here.find((model) => model.capabilities?.includes('tools')) ?? here[0])?.id ?? '';
}
