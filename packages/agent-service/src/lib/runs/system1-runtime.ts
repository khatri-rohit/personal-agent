/**
 * System 1 scorer wiring from config; one process-wide health daemon.
 */

import {
  buildEffortLadder,
  createSystem1Port,
  modelOwnsAuto,
  System1Health,
  type System1ClientConfig,
  type System1Port,
} from '@agent/agent-core';
import type {
  ProviderId,
  ModelConfig,
  System1Mode,
} from '@agent/agent-models';

export type System1Settings = {
  client: System1ClientConfig;
  mode: System1Mode;
  withLocal: boolean;
};

const DEFAULT_URL = 'http://127.0.0.1:11434/v1/systemone';
const DEFAULT_MODEL = 'nimble-v3:9b';
const DEFAULT_TIMEOUT_MS = 5000;
const RUN_BUDGET_CAP_MS = 60_000;
const RUN_BUDGET_SHARE = 0.05;

const health = new System1Health();

function parseMode(raw: string | undefined): System1Mode {
  const value = raw?.trim().toLowerCase();
  if (!value) return 'enforce';
  if (value === 'off' || value === 'shadow' || value === 'enforce')
    return value;
  console.warn(
    `[system1] SYSTEMONE_MODE="${raw}" is not off|shadow|enforce; using enforce`,
  );
  return 'enforce';
}

function parseTimeout(raw: string | undefined): number {
  const value = Number(raw);
  return Number.isFinite(value) && value >= 50
    ? Math.floor(value)
    : DEFAULT_TIMEOUT_MS;
}

/** Read once, when the service is created; null = turned off. */
export function system1SettingsFrom(env: Record<string, string | undefined>): System1Settings | null {
  const url = env.OLLAMA_SYSTEMONE_URL?.trim() || DEFAULT_URL;
  const mode = parseMode(env.SYSTEMONE_MODE);
  if (mode === 'off') return null;
  return {
    client: {
      url,
      model: env.SYSTEMONE_MODEL?.trim() || DEFAULT_MODEL,
      timeoutMs: parseTimeout(env.SYSTEMONE_TIMEOUT_MS),
    },
    mode,
    withLocal: env.SYSTEMONE_WITH_LOCAL === '1',
  };
}

function allowedFor(
  settings: System1Settings,
  provider: ProviderId,
): boolean {
  return provider !== 'local' || settings.withLocal;
}

/** A fresh port for one run, or undefined (never consulted). */
export function system1PortForRun(
  settings: System1Settings | null,
  provider: ProviderId,
  maxWallMs: number,
): System1Port | undefined {
  if (!settings || settings.mode === 'off' || !allowedFor(settings, provider))
    return undefined;
  const runBudgetMs = Math.min(RUN_BUDGET_CAP_MS, maxWallMs * RUN_BUDGET_SHARE);
  return createSystem1Port({
    client: settings.client,
    health,
    mode: settings.mode,
    runBudgetMs,
  });
}

/** System 1 may apply effort decisions on this provider (Auto is meaningful). */
export function system1EnforceAvailable(settings: System1Settings | null, provider: ProviderId): boolean {
  return Boolean(
    settings && settings.mode === 'enforce' && allowedFor(settings, provider),
  );
}

/** "Auto" makes sense for this model and provider (the picker offers it while System 1 runs). */
export function system1AutoFor(
  settings: System1Settings | null,
  provider: ProviderId,
  config: ModelConfig,
): boolean {
  return (
    system1EnforceAvailable(settings, provider) &&
    !modelOwnsAuto(config) &&
    // Without a stated default there is no level to move from.
    config.thinking.default !== null &&
    buildEffortLadder(config) !== null
  );
}
