import express, { type Express } from 'express';
import { API_MOUNTS } from '@agent/agent-models';

import { memoryRouter } from './memory/memory.routes';
import { modelsRouter } from './models/models.routes';
import { accessGuard, accessPolicyFromEnv, API_TOKEN_FILE, hostGuard, loadOrCreateSecret } from './platform/access';
import { hostRouter } from './platform/host.routes';
import { Login } from './platform/login';
import { errorHandler } from './platform/http-errors';
import type { AgentService } from '@agent/agent-service';
import type { Logger } from './platform/logger';
import { createHttpLogger } from './platform/logger';
import { staticUi } from './platform/static-ui';
import { runsRouter } from './runs/runs.routes';
import { skillsRouter } from './skills/skills.routes';
import { threadsRouter, type PickFolder } from './threads/threads.routes';
import { voiceRouter } from './voice/voice.routes';

export type AppOptions = {
  /** The built chat UI to serve on this origin; `null` or absent = headless (API only). */
  uiDir?: string | null;
  /** Admit browser pages (off when bound beyond loopback). */
  browser?: boolean;
  /** The native folder dialog behind POST /workspace/pick (an OS port of the app). */
  pickFolder?: PickFolder;
  /** Stops this process (POST /server/stop, for a newer version that wants to start). */
  stop?: () => void;
};

/**
 * The HTTP app with every middleware and router, in the order the API has
 * always mounted them. `main.ts` only adds `listen` and start-up work, so
 * the contract tests drive exactly what users hit.
 */
export function createApp(service: AgentService, logger: Logger, options: AppOptions = {}): Express {
  const app = express();

  // Only this user's own page and programs drive the API (platform/access.ts).
  const login = new Login(service.home());
  const access = accessPolicyFromEnv(
    { apiToken: loadOrCreateSecret(service.home(), API_TOKEN_FILE), browserToken: login.browserToken },
    process.env,
    { browser: options.browser ?? true },
  );
  app.use(hostGuard(access));
  app.use('/api', accessGuard(access));

  app.use(express.json({ limit: '25mb' }));

  // Request-scoped structured logging: stamps x-request-id, logs each request in/out.
  // SSE event streams and OPTIONS preflight are skipped (see createHttpLogger).
  app.use(createHttpLogger(logger));

  // Agent endpoints (no two routers share a path, so order does not matter)
  app.use(
    API_MOUNTS.agent,
    hostRouter(service, login, options.stop),
    skillsRouter(service),
    modelsRouter(service),
    threadsRouter(service, options.pickFolder),
    runsRouter(service),
    memoryRouter(service),
  );

  // Voice (Speaches, not Ollama): 503 while it is not running. Nothing on the run path depends on it.
  app.use(API_MOUNTS.voice, voiceRouter(service));

  // The chat UI on the same origin; any other GET outside /api gets its shell.
  if (options.uiDir) app.use(staticUi(options.uiDir));

  app.use(errorHandler);
  return app;
}
