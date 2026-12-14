/**
 * Express app factory: access guards, API routers, optional static chat UI,
 * voice proxy, and the shared error handler.
 */
import express, { type Express } from 'express';
import { API_MOUNTS } from '@agent/agent-models';

import { memoryRouter } from './memory/memory.routes';
import { modelsRouter } from './models/models.routes';
import { accessGuard, accessPolicyFromEnv, API_TOKEN_FILE, hostGuard, loadOrCreateSecret } from './platform/access';
import { hostRouter } from './platform/host.routes';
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
  uiDir?: string | null;
  browser?: boolean;
  pickFolder?: PickFolder;
  stop?: () => void;
};

/** Mounts middleware and every API router in the order the contract tests pin. */
export function createApp(service: AgentService, logger: Logger, options: AppOptions = {}): Express {
  const app = express();

  const access = accessPolicyFromEnv(loadOrCreateSecret(service.home(), API_TOKEN_FILE), process.env, {
    browser: options.browser ?? true,
  });
  app.use(hostGuard(access));
  app.use('/api', accessGuard(access));

  app.use(express.json({ limit: '25mb' }));

  app.use(createHttpLogger(logger));

  app.use(
    API_MOUNTS.agent,
    hostRouter(service, options.stop),
    skillsRouter(service),
    modelsRouter(service),
    threadsRouter(service, options.pickFolder),
    runsRouter(service),
    memoryRouter(service),
  );

  app.use(API_MOUNTS.voice, voiceRouter(service));

  if (options.uiDir) app.use(staticUi(options.uiDir));

  app.use(errorHandler);
  return app;
}
