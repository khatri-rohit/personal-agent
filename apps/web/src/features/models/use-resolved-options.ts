import { useMemo } from 'react';

import type { ComposerOptions } from '@/api/agent-client';
import { readStoredModel } from '@/features/composer/composer-prefs';
import { useModelList } from './providers';
import { resolveModel } from './resolve-model';

/** The composer's options with the model a send really uses. Nothing is saved: the thread keeps its own model until a send. */
export function useResolvedOptions(options: ComposerOptions): ComposerOptions {
  const { models, loaded } = useModelList(options.provider);
  return useMemo(() => {
    const model = resolveModel({
      provider: options.provider,
      wanted: options.model,
      models: loaded ? models : null,
      lastLocal: readStoredModel('local'),
    });
    return model === options.model ? options : { ...options, model };
  }, [options, models, loaded]);
}
