import { readFile } from 'node:fs/promises';
import path from 'node:path';

import {
  emptyModelSettings,
  isModelSettingRole,
  isSideCallThinking,
  MODEL_SETTING_ROLES,
  type ModelSettings,
  type OllamaEndpoint,
  type ResolvedModelSetting,
  type ResolvedModelSettings,
  type SideCallThinking,
} from '@agent/agent-models';

import { writeFileAtomic } from '../platform/atomic-write';
import { providerOffers } from './provider-models';

const SETTINGS_FILE = 'model-settings.json';

function settingsPath(home: string): string {
  return path.join(home, SETTINGS_FILE);
}

/** A saved pick. Files from before 2026-12 hold `{ model, endpoint }`; a local pick there no longer applies. */
function savedPick(value: unknown): string | null {
  if (typeof value === 'string') return value;
  if (typeof value !== 'object' || value === null) return null;
  const { model, endpoint } = value as Record<string, unknown>;
  if (typeof model !== 'string') return null;
  return endpoint === 'local' ? '' : model;
}

/**
 * Read the settings file. Corrupt or partially-shaped files warn once and
 * degrade to the defaults: the dialog can never brick the harness.
 */
export async function readModelSettings(home: string): Promise<ModelSettings> {
  const defaults = emptyModelSettings();
  let raw: string;
  try {
    raw = await readFile(settingsPath(home), 'utf8');
  } catch {
    return defaults; // No file yet — normal first-run state.
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    console.warn(
      `[models] ${SETTINGS_FILE} is not valid JSON; using the defaults (${error instanceof Error ? error.message : error})`,
    );
    return defaults;
  }
  if (typeof parsed !== 'object' || parsed === null) {
    console.warn(`[models] ${SETTINGS_FILE} has an unexpected shape; using the defaults`);
    return defaults;
  }
  const file = parsed as Record<string, unknown>;
  const roles = file.roles;
  if (roles !== undefined) {
    if (typeof roles !== 'object' || roles === null) {
      console.warn(`[models] ${SETTINGS_FILE} roles is malformed; using the defaults`);
      return defaults;
    }
    for (const role of MODEL_SETTING_ROLES) {
      const setting = (roles as Record<string, unknown>)[role];
      if (setting === undefined) continue;
      const pick = savedPick(setting);
      if (pick === null) console.warn(`[models] ${SETTINGS_FILE} roles.${role} is malformed; ignoring it`);
      else defaults.roles[role] = pick;
    }
  }
  const thinking = file.thinking;
  if (typeof thinking === 'object' && thinking !== null) {
    const t = thinking as Record<string, unknown>;
    if (t.summary !== undefined) {
      if (isSideCallThinking(t.summary)) defaults.thinking.summary = t.summary;
      else console.warn(`[models] ${SETTINGS_FILE} thinking.summary is invalid; ignoring it`);
    }
    if (t.learningReview !== undefined) {
      if (isSideCallThinking(t.learningReview)) defaults.thinking.learningReview = t.learningReview;
      else console.warn(`[models] ${SETTINGS_FILE} thinking.learningReview is invalid; ignoring it`);
    }
  }
  if (typeof file.webFallbacks === 'boolean') defaults.webFallbacks = file.webFallbacks;
  return defaults;
}

/** Atomic write: readers never see a partial file; last write wins. */
export async function writeModelSettings(home: string, settings: ModelSettings): Promise<void> {
  await writeFileAtomic(settingsPath(home), JSON.stringify(settings, null, 2) + '\n');
}

/**
 * Resolve every role for one run: the user's pick, else the run's own model.
 * Picks are the connected provider's, so a local run ignores them, and so
 * does a run after the provider dropped the model.
 */
export async function resolveModelSettings(
  home: string,
  runModel: string,
  runEndpoint: OllamaEndpoint,
): Promise<ResolvedModelSettings> {
  const { roles, thinking } = await readModelSettings(home);
  const resolve = (pick: string): ResolvedModelSetting =>
    pick !== '' && runEndpoint === 'cloud' && providerOffers(pick)
      ? { model: pick, endpoint: 'cloud', source: 'file' }
      : { model: runModel, endpoint: runEndpoint, source: 'default' };
  return {
    roles: { fast: resolve(roles.fast), strong: resolve(roles.strong), summary: resolve(roles.summary) },
    thinking,
  };
}

/**
 * Side-call budget for a thinking preference. Thinking tokens eat max_tokens,
 * so the cap rises with the preference and the timeout scales with it.
 */
export function sideCallBudget(
  thinking: SideCallThinking,
): { maxTokens: number; timeoutMs: number } {
  switch (thinking) {
    case 'off':
      return { maxTokens: 1_500, timeoutMs: 20_000 };
    case 'low':
      return { maxTokens: 2_000, timeoutMs: 20_000 };
    case 'medium':
      return { maxTokens: 2_500, timeoutMs: 30_000 };
    case 'high':
      return { maxTokens: 3_500, timeoutMs: 45_000 };
  }
}

/** Parse + validate a PUT body into ModelSettings; returns problems for a 400. */
export function parseModelSettingsBody(
  body: unknown,
): { ok: true; settings: ModelSettings } | { ok: false; problems: string[] } {
  const problems: string[] = [];
  if (typeof body !== 'object' || body === null) {
    return { ok: false, problems: ['body must be a JSON object'] };
  }
  const input = body as Record<string, unknown>;
  const allowed = new Set(['roles', 'thinking', 'webFallbacks']);
  for (const key of Object.keys(input)) {
    if (!allowed.has(key)) problems.push(`unknown field "${key}"`);
  }
  const settings = emptyModelSettings();
  const roles = input.roles;
  if (roles !== undefined) {
    if (typeof roles !== 'object' || roles === null) {
      problems.push('roles must be an object');
    } else {
      for (const key of Object.keys(roles as Record<string, unknown>)) {
        if (!isModelSettingRole(key)) problems.push(`unknown role "${key}"`);
      }
      for (const role of MODEL_SETTING_ROLES) {
        const setting = (roles as Record<string, unknown>)[role];
        if (setting === undefined) continue;
        if (typeof setting !== 'string') {
          problems.push(`roles.${role} must be a model id, or "" for the thread's model`);
          continue;
        }
        settings.roles[role] = setting.trim();
      }
    }
  }
  const thinking = input.thinking;
  if (thinking !== undefined) {
    if (typeof thinking !== 'object' || thinking === null) {
      problems.push('thinking must be an object');
    } else {
      const t = thinking as Record<string, unknown>;
      for (const key of Object.keys(t)) {
        if (key !== 'summary' && key !== 'learningReview') {
          problems.push(`unknown thinking field "${key}"`);
        }
      }
      if (t.summary !== undefined) {
        if (isSideCallThinking(t.summary)) settings.thinking.summary = t.summary;
        else problems.push('thinking.summary must be off | low | medium | high');
      }
      if (t.learningReview !== undefined) {
        if (isSideCallThinking(t.learningReview)) settings.thinking.learningReview = t.learningReview;
        else problems.push('thinking.learningReview must be off | low | medium | high');
      }
    }
  }
  if (input.webFallbacks !== undefined) {
    if (typeof input.webFallbacks === 'boolean') settings.webFallbacks = input.webFallbacks;
    else problems.push('webFallbacks must be true or false');
  }
  return problems.length > 0 ? { ok: false, problems } : { ok: true, settings };
}
