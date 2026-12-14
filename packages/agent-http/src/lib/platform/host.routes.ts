/** Version, workspace list/open, and cooperative server stop for CLI upgrades. */
import { Router, type Request, type Response } from 'express';
import {
  API_ROUTES,
  PROTOCOL_VERSION,
  isWorkspaceKind,
  type ChosenFolders,
  type OpenedFolder,
  type VersionInfo,
  type WorkspaceFiles,
} from '@agent/agent-models';
import {
  WORKSPACE_NOT_PICKED,
  chosenWorkspaces,
  listWorkspacePickerFiles,
  rememberWorkspace,
  resolveWorkspaceDir,
  workspaceAllowed,
  type AgentService,
} from '@agent/agent-service';

import { tokenOnly, type ApiClientKind } from './access';
import { asyncRoute } from './http-errors';

/**
 * The server itself: what it runs, and what the command-line start asks of a
 * running server (open a folder, make way for a newer version).
 */
export function hostRouter(service: AgentService, stop?: () => void): Router {
  const router = Router();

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

  router.get(API_ROUTES['workspace.files'].path, asyncRoute(async (req: Request, res: Response) => {
    const threadId =
      typeof req.query.threadId === 'string' ? req.query.threadId.trim() : '';
    const workspaceRootRaw =
      typeof req.query.workspaceRoot === 'string'
        ? req.query.workspaceRoot.trim()
        : '';
    if (!threadId && !workspaceRootRaw) {
      return res.status(400).json({ error: 'threadId or workspaceRoot is required' });
    }
    const trusted =
      (res.locals.client as ApiClientKind | undefined) === 'token';
    let root: string;
    if (threadId) {
      const store = await service.threads();
      const thread = store.getThread(threadId);
      if (!thread) return res.status(404).json({ error: 'Thread not found' });
      if (!isWorkspaceKind(thread.kind) || !thread.workspaceRoot) {
        return res
          .status(400)
          .json({ error: 'file listing is only available on a workspace thread' });
      }
      root = thread.workspaceRoot;
    } else {
      const resolved = await resolveWorkspaceDir(
        workspaceRootRaw,
        service.config.homedir,
      );
      if (!resolved.ok) return res.status(400).json({ error: resolved.error });
      if (!(await workspaceAllowed(service, resolved.root, trusted))) {
        return res.status(403).json({ error: WORKSPACE_NOT_PICKED });
      }
      root = resolved.root;
    }
    const files = await listWorkspacePickerFiles(root);
    return res.json({ files } satisfies WorkspaceFiles);
  }));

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
