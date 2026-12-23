/**
 * The HTTP adapter over agent-service (type:adapter): routes
 * from the protocol table, access, logging, errors, the voice proxy
 * and the static chat UI. `apps/agent` creates the service and listens.
 */
export { createApp, type AppOptions } from './lib/app';
export { isLoopbackHost } from './lib/platform/access';
export { createLogger, type Logger } from './lib/platform/logger';
export { resolveUiDir } from './lib/platform/static-ui';
export type {
  PickFolder,
  PickFolderResult,
} from './lib/threads/threads.routes';
