/**
 * Reads and writes the saved side-call and web-fallback settings under AGENT_HOME.
 */

import { readFile } from 'node:fs/promises';
import path from 'node:path';

import {
  emptyModelSettings,
  isSideCallThinking,
  type ModelSettings,
  type OllamaEndpoint,
  type SideCallSettings,
} from '@agent/agent-models';

import { writeJsonAtomic } from '../platform/atomic-write';
import { providerOffers } from './provider-models';

const SETTINGS_FILE = 'model-settings.json';

function settingsPath(home: string): string {
  return path.join(home, SETTINGS_FILE);
}

/** The summary model, also from a file written before 0.3 (`roles.summary`). */
function savedSummaryModel(file: Record<string, unknown>): string {
  if (typeof file.summaryModel === 'string') return file.summaryModel;
  const old = (file.roles as { summary?: unknown } | null | undefined)?.summary;
  if (typeof old === 'string') return old;
  const { model, endpoint } = (old ?? {}) as { model?: unknown; endpoint?: unknown };
  return typeof model === 'string' && endpoint !== 'local' ? model : '';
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
  defaults.summaryModel = savedSummaryModel(file);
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
  await writeJsonAtomic(settingsPath(home), settings);
}

/**
 * The side-call settings of one run: the user's summary model, else the
 * run's own model. The pick is the connected provider's, so a local run
 * ignores it, and so does a run after the provider dropped the model.
 */
export async function resolveModelSettings(
  home: string,
  runModel: string,
  runEndpoint: OllamaEndpoint,
): Promise<SideCallSettings> {
  const { summaryModel, thinking } = await readModelSettings(home);
  const usable = summaryModel !== '' && runEndpoint === 'cloud' && providerOffers(summaryModel);
  return { summaryModel: usable ? summaryModel : runModel, thinking };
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
  const allowed = new Set(['summaryModel', 'thinking', 'webFallbacks']);
  for (const key of Object.keys(input)) {
    if (!allowed.has(key)) problems.push(`unknown field "${key}"`);
  }
  const settings = emptyModelSettings();
  if (input.summaryModel !== undefined) {
    if (typeof input.summaryModel === 'string') settings.summaryModel = input.summaryModel.trim();
    else problems.push('summaryModel must be a model id, or "" for the chat\'s model');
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
