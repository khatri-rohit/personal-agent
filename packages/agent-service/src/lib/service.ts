import { existsSync } from 'node:fs';
import path from 'node:path';

import {
  configureOllama,
  configureProtectedFiles,
  configureSkillRoots,
  configureSubagentRoot,
  configureWebFallbacks,
  listSkillCatalogs,
  listTools,
  RunManager,
  standardUserSkillRoots,
  subagentProfileWarnings,
} from '@agent/agent-core';

import type { HarnessVersion } from '@agent/agent-models';

import type { AgentConfig } from './config';
import { ApprovalStore } from './approvals/approval-store';
import { BrowserSessions } from './browser/browser-sessions';
import { BROWSER_TOKEN_FILE, BrowserSetup } from './browser/browser-setup';
import { FeatureChecks } from './features/local-features';
import { createLearningLoop, type LearningLoop } from './memory/learning-loop';
import { MemoryStore } from './memory/memory-store';
import { readModelSettings } from './models/model-settings-store';
import { CREDENTIALS_FILE, OllamaConnection } from './models/ollama-connection';
import { openThreadStore, type ThreadStore } from './threads/thread-store';

/** What shipped with this build; the app finds it, the service never searches. */
export type InstallInfo = Readonly<{
  /** The built-in skills folder; null = none. */
  skillsDir: string | null;
  /** The code this build was made from; null when the build carries no stamp. */
  harnessVersion: HarnessVersion | null;
  /** The product version of this build; null when the build carries no stamp. */
  productVersion: string | null;
}>;

/**
 * The host: the one owner of the state that derives from an agent home and
 * its config. Transports (HTTP routes, the CLI later) hold this object and
 * nothing else. One per process: the engine keeps
 * process-wide caches (skill roots, sub-agent profiles, model clients).
 */
export interface AgentService {
  readonly config: AgentConfig;
  readonly install: InstallInfo;
  /** The connection to Ollama: URLs and the account key. */
  readonly ollama: OllamaConnection;
  /** Which optional local services (voice, System 1) run now. */
  readonly features: FeatureChecks;
  /** In-memory runs: SSE replay, choices, one active run per thread. */
  readonly runs: RunManager;
  readonly learning: LearningLoop;
  /** The threads' connections to the user's browser. */
  readonly browsers: BrowserSessions;
  /** What the browser needs on this computer (`browser setup`). */
  readonly browserSetup: BrowserSetup;
  /**
   * The agent home. Every call also re-applies the skill roots (builtin,
   * ~/.agents/skills, $AGENT_HOME/skills): core's contract is that hosts
   * call it on every request, and it is a no-op when nothing changed.
   */
  home(): string;
  threads(): Promise<ThreadStore>;
  memory(): MemoryStore;
  /** Graduated allow rules for workspace spawns (session memory + AGENT_HOME allowlists). */
  approvals(): ApprovalStore;
  /** True once `close` began: new runs are refused. */
  closing(): boolean;
  /**
   * Graceful stop: refuse new runs, cancel the ones going, wait up to
   * `timeoutMs` for them to write their last rows. True if all settled.
   */
  close(timeoutMs: number): Promise<boolean>;
}

/** The files of the home that hold a secret (agent-http writes the token). */
const SECRET_FILES = ['api-token', CREDENTIALS_FILE, BROWSER_TOKEN_FILE];

let created = false;

/** Resolved once: AGENT_HOME, else ~/.local/personal-assistant, else the legacy ~/.local/agent if only that exists. */
export function resolveHome(config: Pick<AgentConfig, 'agentHome' | 'homedir'>): string {
  if (config.agentHome) return config.agentHome;
  const resolved = path.join(config.homedir, '.local', 'personal-assistant');
  const legacy = path.join(config.homedir, '.local', 'agent');
  if (!existsSync(resolved) && existsSync(legacy)) return legacy;
  return resolved;
}

export function createAgentService(options: { config: AgentConfig; install: InstallInfo }): AgentService {
  if (created) {
    throw new Error('An AgentService already exists in this process; the engine allows one.');
  }
  created = true;
  const { config, install } = options;
  const dir = resolveHome(config);
  configureProtectedFiles(SECRET_FILES.map((name) => path.join(dir, name)));
  const ollama = new OllamaConnection(config, dir);
  configureOllama(() => ollama.access());
  const { firecrawl: firecrawlKey, tavily: tavilyKey } = config.webKeys;
  configureWebFallbacks(async () => {
    const { webFallbacks } = await readModelSettings(dir);
    return {
      firecrawl: webFallbacks || firecrawlKey !== undefined,
      tavily: webFallbacks || tavilyKey !== undefined,
      ...(firecrawlKey ? { firecrawlKey } : {}),
      ...(tavilyKey ? { tavilyKey } : {}),
    };
  });
  const browserSetup = new BrowserSetup(dir);
  const browsers = new BrowserSessions(browserSetup);
  const features = new FeatureChecks(config, () => browserSetup.ready());
  const runs = new RunManager();
  let agentsConfigured = false;
  let storePromise: Promise<ThreadStore> | undefined;
  let memoryStore: MemoryStore | undefined;

  const home = (): string => {
    // Lowest to highest: builtin, ~/.agents/skills, $AGENT_HOME/skills.
    // A bound workspace's .agents/skills is overlaid per run and only adds
    // names (core `skills.ts`). No-op when unchanged.
    configureSkillRoots([
      ...(install.skillsDir ? [{ scope: 'builtin' as const, id: 'builtin', path: install.skillsDir }] : []),
      ...standardUserSkillRoots(dir, config.homedir),
    ]);
    if (!agentsConfigured) {
      agentsConfigured = true;
      // User sub-agents: $AGENT_HOME/agents/<name>.md. Bad files are skipped, not fatal.
      configureSubagentRoot(
        path.join(dir, 'agents'),
        listTools().map((tool) => tool.definition.function.name),
      );
      for (const warning of subagentProfileWarnings()) {
        console.warn(`[agents] skipped ${warning}`);
      }
      // Once at boot: packs that will not load, with the reason.
      const catalogs = listSkillCatalogs();
      for (const entry of [...catalogs.builtin, ...catalogs.user]) {
        if (entry.issue === 'invalid') {
          console.warn(`[skills] skipped ${entry.root}/${entry.folder}: ${entry.reason ?? 'invalid'}`);
        }
      }
    }
    return dir;
  };

  const threads = (): Promise<ThreadStore> => {
    if (!storePromise) {
      storePromise = openThreadStore(home()).then((store) => {
        // Threads from before the search index: indexed once, off the request path.
        store.backfillSearchIndex().catch((error: unknown) => {
          console.warn('[search] backfill failed:', error instanceof Error ? error.message : error);
        });
        return store;
      });
    }
    return storePromise;
  };

  const memory = (): MemoryStore => {
    if (!memoryStore) memoryStore = new MemoryStore(home());
    return memoryStore;
  };

  const approvals = (): ApprovalStore => {
    if (!approvalStore) approvalStore = new ApprovalStore(home());
    return approvalStore;
  };

  let stopping = false;
  let approvalStore: ApprovalStore | undefined;
  const closing = (): boolean => stopping;
  const close = async (timeoutMs: number): Promise<boolean> => {
    stopping = true;
    const settled = await runs.drain(timeoutMs);
    await browsers.closeAll();
    return settled;
  };

  const base: ServiceCore = { config, install, ollama, features, runs, browsers, browserSetup, home, threads, memory, approvals, closing, close };
  return { ...base, learning: createLearningLoop(base) };
}

/** The service without the parts built from it (what the learning loop needs). */
export type ServiceCore = Omit<AgentService, 'learning'>;
