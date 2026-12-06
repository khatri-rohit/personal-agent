import {
  buildEffortLadder,
  createSystem1Port,
  modelOwnsAuto,
  System1Health,
  type System1ClientConfig,
  type System1Port,
} from '@agent/agent-core';
import type {
  OllamaEndpoint,
  OllamaModelConfig,
  System1Mode,
} from '@agent/agent-models';

/**
 * Host wiring for System 1, from the service config (env keys):
 * - OLLAMA_SYSTEMONE_URL   endpoint (default: Ollama on this computer)
 * - SYSTEMONE_MODEL        scorer model (default nimble-v3:9b)
 * - SYSTEMONE_MODE         off | shadow | enforce (default enforce: Auto is offered,
 *                          and only runs where the user picks Auto change)
 * - SYSTEMONE_TIMEOUT_MS   per-call timeout (default 5000)
 * - SYSTEMONE_WITH_LOCAL   1 = also on local-endpoint runs (shares the daemon's VRAM)
 */
export type System1Settings = {
  client: System1ClientConfig;
  mode: System1Mode;
  withLocal: boolean;
};

const DEFAULT_URL = 'http://127.0.0.1:11434/v1/systemone';
const DEFAULT_MODEL = 'nimble-v3:9b';
const DEFAULT_TIMEOUT_MS = 5000;
/** Per-run ceiling on System 1 wall time, before the share of maxWallMs. */
const RUN_BUDGET_CAP_MS = 60_000;
const RUN_BUDGET_SHARE = 0.05;

// One daemon serves every run: breaker and in-flight limit are process-wide.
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

/** Local runs share the daemon's VRAM with the scorer: off unless opted in. */
function allowedFor(
  settings: System1Settings,
  endpoint: OllamaEndpoint,
): boolean {
  return endpoint === 'cloud' || settings.withLocal;
}

/** A fresh port for one run, or undefined (never consulted). */
export function system1PortForRun(
  settings: System1Settings | null,
  endpoint: OllamaEndpoint,
  maxWallMs: number,
): System1Port | undefined {
  if (!settings || settings.mode === 'off' || !allowedFor(settings, endpoint))
    return undefined;
  const runBudgetMs = Math.min(RUN_BUDGET_CAP_MS, maxWallMs * RUN_BUDGET_SHARE);
  return createSystem1Port({
    client: settings.client,
    health,
    mode: settings.mode,
    runBudgetMs,
  });
}

/** System 1 may apply effort decisions on this endpoint (Auto is meaningful). */
export function system1EnforceAvailable(settings: System1Settings | null, endpoint: OllamaEndpoint): boolean {
  return Boolean(
    settings && settings.mode === 'enforce' && allowedFor(settings, endpoint),
  );
}

/** "Auto" makes sense for this model and endpoint (the picker offers it while System 1 runs). */
export function system1AutoFor(
  settings: System1Settings | null,
  endpoint: OllamaEndpoint,
  config: OllamaModelConfig,
): boolean {
  return (
    system1EnforceAvailable(settings, endpoint) &&
    !modelOwnsAuto(config) &&
    buildEffortLadder(config) !== null
  );
}
