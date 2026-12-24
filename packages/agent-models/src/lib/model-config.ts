/** What a model can do, whichever provider offers it. Shared by core, the HTTP API and the web UI. */

import type { ModelPrice } from './pricing';

export type ListedModel = {
  id: string;
  /** Local: on the machine Ollama runs on. */
  runsIn: 'cloud' | 'local';
  size: number | null;
  contextLength: number | null;
  capabilities: string[] | null;
  /** Only where the provider's list says it (OpenCode). */
  price?: ModelPrice;
  mayTrain?: true;
  keepsData?: true;
};

export type ThinkingValue = boolean | string;

export type ThinkingMode = 'none' | 'boolean' | 'levels' | 'mixed';

export type ThinkingConfig = {
  supported: boolean;
  values: ThinkingValue[];
  default: ThinkingValue | null;
  mode: ThinkingMode;
};

export type ModelConfig = {
  model: string;
  capabilities: string[];
  contextLength: number | null;
  thinking: ThinkingConfig;
  supportsTools: boolean;
  supportsVision: boolean;
  system1Auto?: boolean;
  /** It thinks before every reply and cannot be told not to. */
  alwaysThinks?: true;
  /** It takes no `temperature`. */
  fixedTemperature?: true;
  /** Where its reasoning is in a reply. Requests with tools must send it back there. */
  reasoningField?: 'reasoning_content';
  /** What its provider charges; missing when the provider's list does not say. */
  price?: ModelPrice;
};

/** Thinking support from `/api/show`'s `thinking` block. Pure: shared by core and the eval app. */
export function classifyThinking(thinking?: { values?: ThinkingValue[]; default?: ThinkingValue }): ThinkingConfig {
  const values = thinking?.values ?? [];
  const fallback = thinking?.default ?? null;

  if (values.length === 0 || (values.length === 1 && values[0] === false)) {
    return { supported: false, values, default: fallback, mode: 'none' };
  }

  const hasBool = values.some((v) => typeof v === 'boolean');
  const hasStr = values.some((v) => typeof v === 'string');
  const mode: ThinkingMode = hasBool && hasStr ? 'mixed' : hasStr ? 'levels' : 'boolean';

  return { supported: true, values, default: fallback, mode };
}

/** Map a UI/API thinking choice to the OpenAI-compatible `reasoning_effort`. */
export function resolveReasoningEffort(
  cfg: ModelConfig,
  requested: ThinkingValue | undefined,
): string | undefined {
  if (!cfg.thinking.supported) return undefined;

  const req = requested ?? cfg.thinking.default;
  if (req === undefined || req === null) return undefined;

  const off = req === false || req === 'none';
  if (cfg.thinking.mode === 'boolean') {
    return off ? 'none' : 'medium';
  }
  if (off) {
    return cfg.thinking.values.includes(false) ? 'none' : undefined;
  }
  if (req === true) {
    const def = cfg.thinking.default;
    return typeof def === 'string' ? def : 'medium';
  }

  const asStr = String(req);
  if (cfg.thinking.values.includes(asStr)) return asStr;
  return typeof cfg.thinking.default === 'string' ? cfg.thinking.default : undefined;
}

/**
 * The middle thinking level a model offers (e.g. `medium` of low/medium/high):
 * neither the cheapest nor the slowest. `true` for on/off models, null when
 * the model has no thinking.
 */
export function middleThinking(cfg: ThinkingConfig): ThinkingValue | null {
  if (!cfg.supported) return null;
  const levels = cfg.values.filter((value): value is string => typeof value === 'string' && value !== 'none');
  if (levels.length === 0) return true;
  return levels[Math.floor((levels.length - 1) / 2)] ?? levels[0]!;
}
