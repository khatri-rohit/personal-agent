import { cloudModelId, type ProviderId, type ListedModel } from '@agent/agent-models';

/** Used until the person picks a model. */
export const DEFAULT_CLOUD_MODEL = 'glm-5.2';

/**
 * The model a send really uses: the one wanted, in the name its provider
 * lists it by.
 *
 * - Ollama Cloud and OpenCode: one the provider does not list is kept, so a run never moves to a
 *   model the person did not choose; the provider says so if it is gone. OpenCode has no
 *   default: its models change too often.
 * - Local: one that is not installed (a cloud thread opened in local mode)
 *   gives way to the last one used, else one that runs on that machine.
 */
export function resolveModel(input: {
  provider: ProviderId;
  wanted: string;
  /** The provider's models; null until they are known. */
  models: readonly ListedModel[] | null;
  lastLocal: string;
}): string {
  const { provider, models } = input;
  const wanted = input.wanted.trim();
  if (provider !== 'local') {
    const id = wanted || (provider === 'cloud' ? DEFAULT_CLOUD_MODEL : '');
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
