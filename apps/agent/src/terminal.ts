/** Agent home log file and console redirection to structured logs. */
import { mkdirSync, renameSync, statSync } from 'node:fs';
import path from 'node:path';
import { format } from 'node:util';

import { createLogger, type Logger } from '@agent/agent-http';

const MAX_LOG_BYTES = 5 * 1024 * 1024;

/** The server's log, `<home>/logs/agent.log`. The previous one is kept once this one is large. */
export function openLog(home: string): { logger: Logger; file: string } {
  const dir = path.join(home, 'logs');
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'agent.log');
  try {
    if (statSync(file).size > MAX_LOG_BYTES)
      renameSync(file, path.join(dir, 'agent.old.log'));
  } catch {
    /* empty */
  }
  return {
    logger: createLogger({ file, level: process.env.LOG_LEVEL ?? 'info' }),
    file,
  };
}

/** Sends every `console.*` of this process to the log: the libraries use it for diagnostics. */
export function consoleToLog(logger: Logger): void {
  const to =
    (level: 'debug' | 'info' | 'warn' | 'error') =>
    (...args: unknown[]) =>
      logger[level](format(...args));
  console.debug = to('debug');
  console.log = console.info = to('info');
  console.warn = to('warn');
  console.error = to('error');
}
