import { randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { API_MOUNTS, API_ROUTES } from '@agent/agent-models';
import type { NextFunction, Request, Response } from 'express';

/**
 * Who may drive the API. It listens on loopback, where any program of any
 * user of this machine, and any page open in a browser, can reach it.
 *
 * - Every request carries a token: the chat page's own (platform/login.ts),
 *   or a local process's, from AGENT_HOME/api-token. Headers alone prove
 *   nothing: any program can send a browser's.
 * - Answering an approval prompt takes the page's token. Code the agent runs
 *   has the user's permissions and can read api-token, so that one must not
 *   let it approve its own commands.
 * - A second layer, against pages: a browser marks every request with
 *   `Sec-Fetch-Site`, which page scripts cannot forge. Only `same-origin`,
 *   with this server's exact `Origin` if any, is our page. Another localhost
 *   port is `same-site`, a foreign page `cross-site`: both are refused, and
 *   no CORS headers are ever sent.
 * - The `Host` header must name loopback, so a hostile domain that resolves
 *   to 127.0.0.1 (DNS rebinding) is refused before it reaches a route.
 */

export const API_TOKEN_FILE = 'api-token';
export const API_TOKEN_HEADER = 'x-agent-token';
/** The one route without a token: it trades a one-time code for one. */
const LOGIN_URL = `${API_MOUNTS.agent}${API_ROUTES['login.exchange'].path}`;

/** How a request was let in; routes read it from `res.locals.client`. */
export type ApiClientKind = 'browser' | 'token';

/** A random secret kept in the home, created on first start (readable by this user only, where the OS supports it). */
export function loadOrCreateSecret(agentHome: string, name: string): string {
  const file = path.join(agentHome, name);
  if (existsSync(file)) {
    const existing = readFileSync(file, 'utf8').trim();
    if (existing.length >= 32) return existing;
  }
  mkdirSync(agentHome, { recursive: true });
  const token = randomBytes(32).toString('hex');
  writeFileSync(file, `${token}\n`, { encoding: 'utf8', mode: 0o600 });
  return token;
}

const LOOPBACK_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

/** `localhost:3333` → `localhost`; `[::1]:3333` → `[::1]`. */
function hostnameOf(hostHeader: string): string {
  const value = hostHeader.trim().toLowerCase();
  if (value.startsWith('[')) return value.slice(0, value.indexOf(']') + 1);
  return value.split(':')[0] ?? '';
}

function listEnv(raw: string | undefined): string[] {
  return (raw ?? '')
    .split(',')
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
}

export type AccessPolicy = {
  /** For local processes: AGENT_HOME/api-token. */
  apiToken: string;
  /** For the chat page (platform/login.ts). */
  browserToken: string;
  /** Extra host names (AGENT_ALLOWED_HOSTS), for an API reached by another name. */
  hosts: string[];
  /**
   * Whether a browser page is admitted at all. Off when the server is bound
   * to a non-loopback address.
   */
  browser: boolean;
};

export function isLoopbackHost(host: string): boolean {
  return LOOPBACK_HOSTNAMES.has(host.trim().toLowerCase());
}

export function accessPolicyFromEnv(
  tokens: Pick<AccessPolicy, 'apiToken' | 'browserToken'>,
  env: NodeJS.ProcessEnv = process.env,
  options: { browser?: boolean } = {},
): AccessPolicy {
  return { ...tokens, hosts: listEnv(env.AGENT_ALLOWED_HOSTS), browser: options.browser ?? true };
}

/** This server's origin as the browser sees it: the (allow-listed) Host it was reached by. */
function ownOrigin(req: Request): string {
  return `${req.protocol}://${String(req.headers.host ?? '').trim().toLowerCase()}`;
}

/** A browser request is ours only when the browser says so (Fetch Metadata) and any Origin is exactly ours. */
export function isSameOriginBrowser(req: Request): boolean {
  if (req.headers['sec-fetch-site'] !== 'same-origin') return false;
  const origin = req.headers.origin;
  return origin === undefined || origin.trim().toLowerCase() === ownOrigin(req);
}

function isBrowserRequest(req: Request): boolean {
  return req.headers['sec-fetch-site'] !== undefined || req.headers.origin !== undefined;
}

function tokenOf(req: Request): string | undefined {
  const header = req.headers[API_TOKEN_HEADER];
  if (typeof header === 'string' && header.trim()) return header.trim();
  const auth = req.headers.authorization;
  const bearer = typeof auth === 'string' ? /^Bearer\s+(.+)$/i.exec(auth.trim())?.[1] : undefined;
  return bearer?.trim() || undefined;
}

function sameToken(given: string, expected: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Express middleware: the Host check, for every path (the UI shell included). */
export function hostGuard(policy: AccessPolicy) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const host = typeof req.headers.host === 'string' ? hostnameOf(req.headers.host) : '';
    if (!LOOPBACK_HOSTNAMES.has(host) && !policy.hosts.includes(host)) {
      res.status(403).json({ error: `Host "${host}" is not this API. Set AGENT_ALLOWED_HOSTS to reach it by another name.` });
      return;
    }
    next();
  };
}

/** Express middleware for `/api`, mounted after `hostGuard` and before every router. */
export function accessGuard(policy: AccessPolicy) {
  return (req: Request, res: Response, next: NextFunction): void => {
    if (isBrowserRequest(req)) {
      if (!policy.browser || !isSameOriginBrowser(req)) {
        const from = req.headers.origin ?? `a ${String(req.headers['sec-fetch-site'] ?? 'browser')} page`;
        res.status(403).json({ error: `${from} may not use this API: only this server's own page may.` });
        return;
      }
    }
    if (req.method === 'POST' && req.originalUrl === LOGIN_URL) return next();
    const given = tokenOf(req) ?? '';
    const client: ApiClientKind | null = sameToken(given, policy.browserToken)
      ? 'browser'
      : sameToken(given, policy.apiToken)
        ? 'token'
        : null;
    if (!client) {
      res.status(401).json({
        error: `This API needs its token: send the contents of AGENT_HOME/${API_TOKEN_FILE} as "Authorization: Bearer <token>" or "${API_TOKEN_HEADER}".`,
      });
      return;
    }
    res.locals.client = client;
    next();
  };
}

function only(kind: ApiClientKind, error: string) {
  return (_req: Request, res: Response, next: NextFunction): void => {
    if ((res.locals.client as ApiClientKind | undefined) === kind) next();
    else res.status(403).json({ error });
  };
}

/** Express middleware: only a local process with the api-token. */
export const tokenOnly = only('token', 'Only a local program with the API token may do this.');
/** Express middleware: only the person at the chat page. */
export const browserOnly = only('browser', 'Only the person in the chat page may answer this.');
