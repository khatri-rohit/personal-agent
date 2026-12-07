import path from 'node:path';

import { parseHarnessFlags, type HarnessFlags } from '@agent/agent-models';

import { system1SettingsFrom, type System1Settings } from './runs/system1-runtime';
import { voiceSettingsFrom, type VoiceSettings } from './voice/voice-settings';

/**
 * The host's settings, parsed once from the environment.
 * Nothing in the service reads `process.env` or raw strings for config after
 * this; each field is the typed value its consumer uses.
 */
export type AgentConfig = Readonly<{
  /** The user's home directory (os.homedir() in production). */
  homedir: string;
  /** AGENT_HOME as an absolute path; undefined = the default under `homedir`. */
  agentHome: string | undefined;
  /** AGENT_FLAGS. */
  flags: Readonly<HarnessFlags>;
  /** OLLAMA_API_KEY, OLLAMA_BASE_URL, OLLAMA_LOCAL_BASE_URL. Read through `OllamaConnection`, which adds the saved key. */
  ollama: Readonly<{ apiKey: string | undefined; cloudUrl: string | undefined; localUrl: string | undefined }>;
  /** FIRECRAWL_API_KEY, TAVILY_API_KEY: setting one turns that web fallback on. */
  webKeys: Readonly<{ firecrawl: string | undefined; tavily: string | undefined }>;
  /** AGENT_RECORD_MODEL_CALLS=1: keep each model call's exact input and output, for the eval viewer. */
  recordModelCalls: boolean;
  /** AGENT_LEARNING_IDLE_MS: how long a thread stays quiet before its memory review. */
  learningIdleMs: number;
  /** AGENT_WORKSPACE_ROOTS: parent folders whose subfolders open without the picker. */
  workspaceRoots: readonly string[];
  /** OLLAMA_SYSTEMONE_URL and SYSTEMONE_*: null = turned off. Whether it runs: `FeatureChecks`. */
  system1: System1Settings | null;
  /** SPEACHES_* and VOICE_*. Whether it runs: `FeatureChecks`. */
  voice: VoiceSettings;
}>;

const DEFAULT_LEARNING_IDLE_MS = 10 * 60_000;

function text(raw: string | undefined): string | undefined {
  const value = raw?.trim();
  return value ? value : undefined;
}

function positiveNumber(raw: string | undefined, fallback: number): number {
  const value = Number(raw);
  return Number.isFinite(value) && value > 0 ? value : fallback;
}

/** Parse the host's keys out of `env` (the boundary: every later read is typed). */
export function loadConfig(env: Record<string, string | undefined>, homedir: string): AgentConfig {
  const agentHome = env.AGENT_HOME;
  return Object.freeze({
    homedir,
    agentHome: agentHome ? path.resolve(agentHome) : undefined,
    flags: Object.freeze(parseHarnessFlags(env.AGENT_FLAGS)),
    ollama: Object.freeze({
      apiKey: text(env.OLLAMA_API_KEY),
      cloudUrl: text(env.OLLAMA_BASE_URL),
      localUrl: text(env.OLLAMA_LOCAL_BASE_URL),
    }),
    webKeys: Object.freeze({ firecrawl: text(env.FIRECRAWL_API_KEY), tavily: text(env.TAVILY_API_KEY) }),
    recordModelCalls: env.AGENT_RECORD_MODEL_CALLS === '1',
    learningIdleMs: positiveNumber(env.AGENT_LEARNING_IDLE_MS, DEFAULT_LEARNING_IDLE_MS),
    workspaceRoots: Object.freeze(
      (env.AGENT_WORKSPACE_ROOTS ?? '').split(path.delimiter).map((item) => item.trim()).filter(Boolean),
    ),
    system1: system1SettingsFrom(env),
    voice: voiceSettingsFrom(env),
  });
}
