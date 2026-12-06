import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import pino, { type Logger } from 'pino';
import pinoHttp, { type HttpLogger } from 'pino-http';

/** The root logger: JSON lines, appended to `file` (stdout without one). No transports, so it bundles whole. */
export function createLogger(options: { level?: string; file?: string } = {}): Logger {
  const destination = options.file ? pino.destination({ dest: options.file, mkdir: true, sync: true }) : pino.destination(1);
  return pino({ level: options.level ?? 'info', base: null }, destination);
}

/**
 * Express/Node HTTP middleware on `pino-http`. Stamps each request with an
 * `x-request-id` (inbound header or fresh UUID), picks a level from the
 * response status, and skips auto-logging for SSE event streams and CORS
 * preflight. Route handlers get `req.log` carrying `reqId` automatically.
 */
export function createHttpLogger(logger: Logger): HttpLogger {
  return pinoHttp({
    logger,
    genReqId: (req, res) => {
      const inbound = req.headers['x-request-id'];
      const id = (Array.isArray(inbound) ? inbound[0] : inbound) ?? randomUUID();
      res.setHeader('X-Request-Id', id);
      return id;
    },
    customLogLevel: (_req, res, err) => {
      if (err || res.statusCode >= 500) return 'error';
      if (res.statusCode >= 400) return 'warn';
      return 'info';
    },
    customSuccessMessage: (req, res) => `${req.method} ${req.url} ${res.statusCode}`,
    customErrorMessage: (req, res) => `${req.method} ${req.url} ${res.statusCode} error`,
    serializers: {
      req: (req) => ({ id: req.id, method: req.method, url: req.url }),
      res: (res) => ({ statusCode: res.statusCode }),
    },
    autoLogging: { ignore: skipAutoLog },
  });
}

/** Skip noisy/long-lived transports: SSE event streams and CORS preflight. */
function skipAutoLog(req: IncomingMessage): boolean {
  if (req.method === 'OPTIONS') return true;
  return req.url?.includes('/events') ?? false;
}

export type { Logger, HttpLogger };
