/**
 * Host configuration: environment variables are parsed once into `AgentConfig`;
 * nothing downstream reads `process.env` for settings.
 */

import path from 'node:path';

import { parseHarnessFlags, type HarnessFlags } from '@agent/agent-models';

import { system1SettingsFrom, type System1Settings } from './runs/system1-runtime';
import { voiceSettingsFrom, type VoiceSettings } from './voice/voice-settings';
import { positiveNumber } from './platform/env';

export type AgentConfig = Readonly<{
  homedir: string;
  agentHome: string | undefined;
  flags: Readonly<HarnessFlags>;
  ollama: Readonly<{ apiKey: string | undefined; cloudUrl: string | undefined; localUrl: string | undefined }>;
  openCode: Readonly<{ apiKey: string | undefined; url: string | undefined }>;
  webKeys: Readonly<{ firecrawl: string | undefined; tavily: string | undefined }>;
  recordModelCalls: boolean;
  learningIdleMs: number;
  workspaceRoots: readonly string[];
  system1: System1Settings | null;
  voice: VoiceSettings;
}>;

const DEFAULT_LEARNING_IDLE_MS = 10 * 60_000;

function text(raw: string | undefined): string | undefined {
  const value = raw?.trim();
  return value ? value : undefined;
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
    openCode: Object.freeze({ apiKey: text(env.OPENCODE_API_KEY), url: text(env.OPENCODE_BASE_URL) }),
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
