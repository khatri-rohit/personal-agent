import { useEffect, useState } from 'react';
import type { OllamaListedModel } from '@agent/agent-models';

import { fetchCloudOllamaModels } from '@/api/agent-client';

export type ProviderModels = {
  models: OllamaListedModel[];
  /** The list arrived: a model missing from it is not offered. */
  loaded: boolean;
  error: string | null;
};

const NONE: ProviderModels = { models: [], loaded: false, error: null };

/** The models the connected account offers, each with whether it can call tools. */
export function useProviderModels(connected: boolean): ProviderModels {
  const [state, setState] = useState<ProviderModels>(NONE);
  useEffect(() => {
    if (!connected) {
      setState(NONE);
      return;
    }
    let current = true;
    fetchCloudOllamaModels({ tools: true }).then(
      ({ models }) => current && setState({ models, loaded: true, error: null }),
      () => current && setState({ ...NONE, error: 'The list of models could not be loaded.' }),
    );
    return () => {
      current = false;
    };
  }, [connected]);
  return state;
}
