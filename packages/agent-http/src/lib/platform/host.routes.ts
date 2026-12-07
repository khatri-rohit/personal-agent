import { Router, type Request, type Response } from 'express';
import { API_ROUTES, PROTOCOL_VERSION, type ChosenFolders, type OpenedFolder, type VersionInfo } from '@agent/agent-models';
import { chosenWorkspaces, rememberWorkspace, resolveWorkspaceDir, type AgentService } from '@agent/agent-service';

import { tokenOnly } from './access';
import { asyncRoute } from './http-errors';

/**
 * The server itself: what it runs, and what the command-line start asks of a
 * running server (open a folder, make way for a newer version).
 */
export function hostRouter(service: AgentService, stop?: () => void): Router {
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

  router.get(API_ROUTES['workspace.list'].path, asyncRoute(async (_req: Request, res: Response) => {
    res.json({ roots: await chosenWorkspaces(service.home()) } satisfies ChosenFolders);
  }));

  /**
   * Body `{ path }`: the folder the person at the terminal started the command
   * in. It counts as chosen, like one picked in the dialog, so the page may
   * open it. One that cannot be a workspace opens as Home, with the reason.
   */
  router.post(API_ROUTES['workspace.open'].path, tokenOnly, asyncRoute(async (req: Request, res: Response) => {
    const folder: unknown = req.body?.path;
    if (typeof folder !== 'string' || !folder.trim()) return res.status(400).json({ error: 'path is required' });
    const resolved = await resolveWorkspaceDir(folder, service.config.homedir);
    if (!resolved.ok) return res.json({ workspaceRoot: null, refused: resolved.error } satisfies OpenedFolder);
    await rememberWorkspace(service.home(), resolved.root);
    return res.json({ workspaceRoot: resolved.root } satisfies OpenedFolder);
  }));

  router.post(API_ROUTES['server.stop'].path, tokenOnly, (_req: Request, res: Response) => {
    if (!stop) return res.status(404).json({ error: 'This server cannot be stopped this way.' });
    if (service.runs.busy()) return res.status(409).json({ error: 'A run is going.' });
    res.json({ ok: true });
    stop();
    return;
  });

  return router;
}
