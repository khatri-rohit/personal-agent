/** Async route wrapper and the JSON error handler for service refusals and faults. */
import type {
  ErrorRequestHandler,
  Request,
  RequestHandler,
  Response,
} from 'express';
import {
  ServiceError,
  WORKSPACE_NOT_PICKED,
  workspaceAllowed,
  type AgentService,
  type ServiceErrorCode,
} from '@agent/agent-service';

/**
 * Express 4 ignores a rejected handler promise, so the request hangs until the
 * client gives up. Every async route goes through this so a throw reaches
 * `errorHandler` instead.
 */
export function asyncRoute(
  handler: (req: Request, res: Response) => Promise<unknown>,
): RequestHandler {
  return (req, res, next) => {
    handler(req, res).catch(next);
  };
}

const SERVICE_ERROR_STATUS: Record<ServiceErrorCode, number> = {
  invalid: 400,
  forbidden: 403,
  not_found: 404,
  conflict: 409,
};

/**
 * Last middleware: JSON `{ error }` with the error's status. `ServiceError` is
 * an expected refusal; anything else is 500 unless it carries a status. If
 * headers were already sent (e.g. SSE), delegates to Express to close the stream.
 */
export const errorHandler: ErrorRequestHandler = (error, req, res, next) => {
  const refused = error instanceof ServiceError;
  const status = refused
    ? SERVICE_ERROR_STATUS[error.code]
    : typeof error?.status === 'number' && error.status >= 400
      ? error.status
      : 500;
  if (refused) req.log.info({ code: error.code, status }, 'request refused');
  else req.log.error({ err: error, status }, 'request failed');
  if (res.headersSent) {
    next(error);
    return;
  }
  res.status(status).json({
    error: error instanceof Error ? error.message : 'Internal server error',
  });
};

/** The text of a thrown value: its message, or the value as a string. */
export function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export const THREAD_NOT_FOUND = { error: 'Thread not found' };

/** The 403 body when a workspace folder is not one this user picked; null when allowed. */
export async function workspaceRefusal(
  service: Pick<AgentService, 'threads' | 'home' | 'config'>,
  root: string,
  trustedCaller: boolean,
): Promise<{ error: string } | null> {
  return (await workspaceAllowed(service, root, trustedCaller))
    ? null
    : { error: WORKSPACE_NOT_PICKED };
}
