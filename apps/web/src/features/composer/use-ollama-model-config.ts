import { useEffect, useState } from 'react';
import type { OllamaEndpoint, OllamaModelConfig } from '@agent/agent-models';
import { fetchOllamaModelConfig } from '../../api/agent-client';
import { useProviderStatus } from '../models/providers';

const cache = new Map<string, OllamaModelConfig>();

/** Load /api/show snapshot for the selected model (cached in memory). */
export function useOllamaModelConfig(model: string, endpoint: OllamaEndpoint) {
  // By address: another server's model of that name is another model.
  const key = `${useProviderStatus()?.[endpoint].url ?? endpoint} ${model}`;
  const [config, setConfig] = useState<OllamaModelConfig | null>(
    () => cache.get(key) ?? null,
  );

  useEffect(() => {
    if (!model.trim()) {
      setConfig(null);
      return;
    }

    const hit = cache.get(key);
    if (hit) {
      setConfig(hit);
      return;
    }

    let cancelled = false;
    setConfig(null);
    void fetchOllamaModelConfig(model, endpoint)
      .then((next) => {
        if (cancelled) return;
        cache.set(key, next);
        setConfig(next);
      })
      .catch(() => {
        if (!cancelled) setConfig(null);
      });

    return () => {
      cancelled = true;
    };
  }, [endpoint, key, model]);

  return config;
}
