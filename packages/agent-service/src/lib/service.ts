/**
 * Constructs the process-wide `AgentService`: agent home, threads, runs, models,
 * browser sessions, and optional local features from parsed config.
 */

import { existsSync } from 'node:fs';
import path from 'node:path';

import {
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
import { CREDENTIALS_FILE } from './models/credentials-file';
import { connectProviders, type Connections } from './models/connections';
import { UsageReport } from './usage/usage-report';
import { openThreadStore, type ThreadStore } from './threads/thread-store';

type InstallInfo = Readonly<{
  skillsDir: string | null;
  harnessVersion: HarnessVersion | null;
  productVersion: string | null;
}>;

export interface AgentService {
  readonly config: AgentConfig;
  readonly install: InstallInfo;
  /** Whether a chat page is there to answer an approval. Without one, a step that needs it is refused, not waited for. */
  readonly canApprove: boolean;
  readonly ollama: Connections['ollama'];
  readonly openCode: Connections['openCode'];
  readonly features: FeatureChecks;
  readonly runs: RunManager;
  readonly usage: UsageReport;
  readonly learning: LearningLoop;
  readonly browsers: BrowserSessions;
  readonly browserSetup: BrowserSetup;
  home(): string;
  threads(): Promise<ThreadStore>;
  memory(): MemoryStore;
  approvals(): ApprovalStore;
  closing(): boolean;
  close(timeoutMs: number): Promise<boolean>;
}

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

export function createAgentService(options: {
  config: AgentConfig;
  install: InstallInfo;
  canApprove?: boolean;
}): AgentService {
  if (created) {
    throw new Error('An AgentService already exists in this process; the engine allows one.');
  }
  created = true;
  const { config, install, canApprove = true } = options;
  const dir = resolveHome(config);
  configureProtectedFiles(SECRET_FILES.map((name) => path.join(dir, name)));
  const { ollama, openCode } = connectProviders(config, dir, install.productVersion);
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
    configureSkillRoots([
      ...(install.skillsDir ? [{ scope: 'builtin' as const, id: 'builtin', path: install.skillsDir }] : []),
      ...standardUserSkillRoots(dir, config.homedir),
    ]);
    if (!agentsConfigured) {
      agentsConfigured = true;
      configureSubagentRoot(
        path.join(dir, 'agents'),
        listTools().map((tool) => tool.definition.function.name),
      );
      for (const warning of subagentProfileWarnings()) {
        console.warn(`[agents] skipped ${warning}`);
      }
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

  const usage = new UsageReport(dir, threads);
  const base = { usage, config, install, canApprove, ollama, openCode, features, runs, browsers, browserSetup, home, threads, memory, approvals, closing, close };
  return { ...base, learning: createLearningLoop(base) };
}
