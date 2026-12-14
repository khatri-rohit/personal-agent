/**
 * Per-role model picks and side-call thinking (Settings → Models).
 */

import type { OllamaEndpoint } from './ollama-model.js';

export type ModelSettingRole = 'fast' | 'strong' | 'summary';

export const MODEL_SETTING_ROLES: readonly ModelSettingRole[] = ['fast', 'strong', 'summary'] as const;

export type SideCallThinking = 'off' | 'low' | 'medium' | 'high';

export const SIDE_CALL_THINKING_LEVELS: readonly SideCallThinking[] = [
  'off',
  'low',
  'medium',
  'high',
] as const;

export type ModelSettings = {
  roles: Record<ModelSettingRole, string>;
  thinking: {
    summary: SideCallThinking;
    learningReview: SideCallThinking;
  };
  webFallbacks: boolean;
};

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
