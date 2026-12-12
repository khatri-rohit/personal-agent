import type { ThreadKind } from './thread.js';
import { isWorkspaceKind } from './thread.js';

/**
 * A profile is temperature, default model, and loop limits.
 * Which Tools a Mode sees lives on each Tool (`availability`), not here.
 * Home vs workspace is binding.
 * `model` is a harness/CLI default only — web chat model id is UI/thread-owned
 * (`body.model ?? thread.model ?? HOME_MODE.model`), not modeForKind().model.
 */
export type ModeName = 'home' | 'workspace';

export type ModeLimits = {
  maxIterations?: number;
  maxToolCalls?: number;
  maxRepeatedToolCalls: number;
  toolTimeoutMs: number;
  maxPromptTokens?: number;
  maxWallMs: number;
};

export interface ModeConfig {
  name: ModeName;
  model: string;
  temperature: number;
  limits: ModeLimits;
}

export const HOME_MODE: ModeConfig = {
  name: 'home',
  model: 'glm-5.2:cloud',
  temperature: 0.65,
  limits: {
    maxIterations: 40,
    maxToolCalls: 80,
    maxRepeatedToolCalls: 4,
    toolTimeoutMs: 45_000,
    maxPromptTokens: 400_000,
    maxWallMs: 15 * 60_000,
  },
};

/**
 * What a Home run gets at its first browser call that works. A page view
 * costs thousands of tokens and stays in the prompt for some steps: a real
 * run spent half of the Home budget in 8 model calls.
 */
export const HOME_BROWSER_LIMITS = {
  maxIterations: 80,
  maxToolCalls: 160,
  maxPromptTokens: 1_500_000,
  maxWallMs: 30 * 60_000,
} as const satisfies Partial<ModeLimits>;

/** Folder-bound coding profile. Web search is optional (composer flag). */
export const WORKSPACE_MODE: ModeConfig = {
  name: 'workspace',
  model: 'glm-5.3:cloud',
  temperature: 0.2,
  limits: {
    maxIterations: 500,
    maxToolCalls: 1_200,
    maxRepeatedToolCalls: 8,
    toolTimeoutMs: 120_000,
    maxPromptTokens: 10_000_000,
    maxWallMs: 2 * 60 * 60_000,
  },
};

export function modeForKind(kind: ThreadKind | undefined): ModeConfig {
  return isWorkspaceKind(kind) ? WORKSPACE_MODE : HOME_MODE;
}

/**
 * Model per job. `main` is the user's pick for the parent run; sub-agent
 * profiles name a role, and the host maps it to a model id (env-configured,
 * defaulting to `main`).
 */
export type ModelRole = 'main' | 'fast' | 'strong';

export type ModelRoles = Record<ModelRole, string>;

export function resolveModelRoles(input: {
  main: string;
  fast?: string;
  strong?: string;
}): ModelRoles {
  const fast = input.fast?.trim();
  const strong = input.strong?.trim();
  return {
    main: input.main,
    fast: fast || input.main,
    strong: strong || input.main,
  };
}
