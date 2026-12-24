import { useEffect, useState } from 'react';
import { isOpenCode, type ModelConfig, type ProviderId } from '@agent/agent-models';
import { fetchOllamaModelConfig } from '../../api/agent-client';
import { useProviderStatus } from '../models/providers';

const cache = new Map<string, ModelConfig>();

export function useOllamaModelConfig(model: string, endpoint: ProviderId) {
  // By address: another server's model of that name is another model.
  const status = useProviderStatus();
  const key = `${(!isOpenCode(endpoint) && status?.[endpoint].url) || endpoint} ${model}`;
  const [config, setConfig] = useState<ModelConfig | null>(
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
