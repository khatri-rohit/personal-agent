/** What a model can do, asked from whoever offers it. */

import { isOpenCode, type ListedModel, type ModelConfig, type ProviderId } from '@agent/agent-models';

import { getOllamaModelConfig, listOllamaModels, peekOllamaModelConfig } from './ollama-model-config';
import { getOpenCodeModelConfig, listOpenCodeModels, peekOpenCodeModelConfig } from './opencode-models';

export function getModelConfig(model: string, provider: ProviderId): Promise<ModelConfig> {
  return isOpenCode(provider) ? getOpenCodeModelConfig(model, provider) : getOllamaModelConfig(model, provider);
}

/** The answer already here, without asking. */
export function peekModelConfig(model: string, provider: ProviderId): ModelConfig | undefined {
  return isOpenCode(provider) ? peekOpenCodeModelConfig(model, provider) : peekOllamaModelConfig(model, provider);
}

/** The chat models a provider offers now. Throws, with a reason for the user, when it does not say. */
export function listModels(provider: ProviderId): Promise<ListedModel[]> {
  return isOpenCode(provider) ? listOpenCodeModels(provider) : listOllamaModels(provider);
}
