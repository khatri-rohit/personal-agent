import type { OllamaEndpoint } from './ollama-model.js';

/**
 * The jobs a user may give their own model (Settings → Models). Distinct from
 * `ModelRole` in mode.ts (main/fast/strong sub-agent roles). Everything else,
 * thread titles included, runs on the thread's model.
 */
export type ModelSettingRole = 'fast' | 'strong' | 'summary';

export const MODEL_SETTING_ROLES: readonly ModelSettingRole[] = ['fast', 'strong', 'summary'] as const;

/** Thinking preference for a side call (summary, learning review). */
export type SideCallThinking = 'off' | 'low' | 'medium' | 'high';

export const SIDE_CALL_THINKING_LEVELS: readonly SideCallThinking[] = [
  'off',
  'low',
  'medium',
  'high',
] as const;

export type ModelSettings = {
  /** A model id of the connected provider; '' = the thread's model. */
  roles: Record<ModelSettingRole, string>;
  thinking: {
    summary: SideCallThinking;
    learningReview: SideCallThinking;
  };
  /** Try Firecrawl and Tavily when Ollama's web search or fetch finds nothing. */
  webFallbacks: boolean;
};

/** Where a resolved role's model came from, for run_start attribution. */
export type ModelSettingSource = 'file' | 'default';

export type ResolvedModelSetting = {
  model: string;
  endpoint: OllamaEndpoint;
  source: ModelSettingSource;
};

export type ResolvedModelSettings = {
  roles: Record<ModelSettingRole, ResolvedModelSetting>;
  thinking: ModelSettings['thinking'];
};

/** The settings of a home that saved none. */
export function emptyModelSettings(): ModelSettings {
  return {
    roles: { fast: '', strong: '', summary: '' },
    thinking: { summary: 'medium', learningReview: 'high' },
    webFallbacks: false,
  };
}

export function isModelSettingRole(value: unknown): value is ModelSettingRole {
  return typeof value === 'string' && (MODEL_SETTING_ROLES as readonly string[]).includes(value);
}

export function isSideCallThinking(value: unknown): value is SideCallThinking {
  return (
    typeof value === 'string' && (SIDE_CALL_THINKING_LEVELS as readonly string[]).includes(value)
  );
}