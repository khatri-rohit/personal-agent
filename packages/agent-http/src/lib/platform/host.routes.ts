import { Router, type Request, type Response } from 'express';
import { API_ROUTES, PROTOCOL_VERSION, type LoginCode, type VersionInfo } from '@agent/agent-models';
import { rememberWorkspace, resolveWorkspaceDir, type AgentService } from '@agent/agent-service';

import { tokenOnly } from './access';
import { asyncRoute } from './http-errors';
import type { Login } from './login';

/**
 * The server itself: what it runs, how the page signs in, and what the
 * command-line start asks of a running server (open a folder, make way for a
 * newer version).
 */
export function hostRouter(service: AgentService, login: Login, stop?: () => void): Router {
  const router = Router();

  // The eval runner checks both before a suite (a stale API, or one on the
  // wrong home, measures the wrong thing); a start checks the version.
  router.get(API_ROUTES.version.path, (_req: Request, res: Response) => {
    res.json({
      harnessVersion: service.install.harnessVersion,
      productVersion: service.install.productVersion,
      agentHome: service.home(),
      protocolVersion: PROTOCOL_VERSION,
    } satisfies VersionInfo);
  });

  /**
   * A sign-in link for the person at the terminal. `path`: the folder they
   * started the command in, as chosen as one picked in the dialog; the page
   * opens on it (on Home when it cannot be a workspace, with the reason).
   */
  router.post(API_ROUTES['login.code'].path, tokenOnly, asyncRoute(async (req: Request, res: Response) => {
    const raw: unknown = req.body?.path;
    if (typeof raw !== 'string') return res.json({ code: login.issueCode() } satisfies LoginCode);
    const resolved = await resolveWorkspaceDir(raw, service.config.homedir);
    if (!resolved.ok) return res.json({ code: login.issueCode(null), refused: resolved.error } satisfies LoginCode);
    await rememberWorkspace(service.home(), resolved.root);
    return res.json({ code: login.issueCode(resolved.root) } satisfies LoginCode);
  }));

  /** The one route without a token (access.ts): the code is the proof. */
  router.post(API_ROUTES['login.exchange'].path, (req: Request, res: Response) => {
    const code: unknown = req.body?.code;
    const signIn = typeof code === 'string' ? login.exchange(code) : null;
    if (!signIn) return res.status(401).json({ error: 'This sign-in link was already used or has expired.' });
    return res.json(signIn);
  });

  router.post(API_ROUTES['server.stop'].path, tokenOnly, (_req: Request, res: Response) => {
    if (!stop) return res.status(404).json({ error: 'This server cannot be stopped this way.' });
    if (service.runs.busy()) return res.status(409).json({ error: 'A run is going.' });
    res.json({ ok: true });
    stop();
    return;
  });

  return router;
}
