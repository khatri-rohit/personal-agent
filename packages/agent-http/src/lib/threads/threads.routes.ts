/** Threads, ledgers, workspace pick, checkpoints, revert, and run queue. */
import { Router, type Request, type Response } from 'express';
import path from 'node:path';

import {
  errorText,
  API_ROUTES,
  CHECKPOINT_NOT_COVERED,
  artifactMime,
  HOME_MODE,
  isArtifactName,
  isWorkspaceKind,
  normalizeRunPosture,
  parseContextWindowMode,
  parseProviderId,
  parseQueuedRunRequest,
  parseThreadKind,
  type LedgerResponse,
  type RevertResult,
  type RunChanges,
  type ThreadDetail,
  type ThreadKind,
  type ThreadListResponse,
} from '@agent/agent-models';
import { isTokenClient } from '../platform/access';

import {
  InvalidThreadCursorError,
  deleteThread,
  rememberWorkspace,
  resolveWorkspaceDir,
  threadRunIds,
  revertRuns,
  runChanges,
  runFileDiff,
  buildSessionTrail,
  isQueueStarting,
  queueMessage,
  readSettledLastRun,
  sendQueuedNow,
  takeQueued,
  workspaceFilePath,
  type AgentService,
} from '@agent/agent-service';
import { asyncRoute, THREAD_NOT_FOUND, workspaceRefusal } from '../platform/http-errors';


export type PickFolderResult =
  | { ok: true; path: string }
  | { ok: false; reason: 'cancelled' }
  | { ok: false; reason: 'error'; message: string };

export type PickFolder = (initialDir?: string) => Promise<PickFolderResult>;

const noFolderPicker: PickFolder = async () => ({
  ok: false,
  reason: 'error',
  message: 'This host has no folder picker.',
});

/** Always a download, never shown: a page the agent wrote must not run with this origin's rights. */
function sendDownload(res: Response, file: string): void {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.download(file, path.basename(file), { dotfiles: 'allow', cacheControl: false });
}

function parsePositiveInt(value: unknown): number | undefined {
  if (typeof value !== 'string' || !value.trim()) return undefined;
  const n = Number.parseInt(value, 10);
  if (!Number.isFinite(n) || n < 1 || String(n) !== value.trim()) return undefined;
  return n;
}

export function threadsRouter(service: AgentService, pickFolder: PickFolder = noFolderPicker): Router {
  const router = Router();

  router.post(API_ROUTES['workspace.pick'].path, asyncRoute(async (req: Request, res: Response) => {
    const initial =
      typeof req.body?.initialDir === 'string' && req.body.initialDir.trim()
        ? path.resolve(req.body.initialDir.trim())
        : undefined;
    const typed: unknown = isTokenClient(res) ? undefined : req.body?.path;
    const picked: PickFolderResult =
      typeof typed === 'string' && typed.trim() ? { ok: true, path: typed.trim() } : await pickFolder(initial);
    if (!picked.ok && picked.reason === 'cancelled') {
      return res.status(204).send();
    }
    if (!picked.ok) {
      return res.status(500).json({
        error:
          picked.message ||
          'Folder picker failed. Restart the API on this machine and try again.',
      });
    }
    const resolved = await resolveWorkspaceDir(picked.path, service.config.homedir);
    if (!resolved.ok) {
      return res.status(400).json({ error: resolved.error });
    }
    await rememberWorkspace(service.home(), resolved.root);
    return res.json({ workspaceRoot: resolved.root });
  }));

  router.get(API_ROUTES['threads.list'].path, asyncRoute(async (req: Request, res: Response) => {
    const store = await service.threads();
    const kind = parseThreadKind(req.query.kind);
    const workspaceRoot =
      typeof req.query.workspaceRoot === 'string' &&
      req.query.workspaceRoot.trim()
        ? path.resolve(req.query.workspaceRoot.trim())
        : undefined;
    const includeSubagents = req.query.includeSubagents === 'true';
    const q =
      typeof req.query.q === 'string' && req.query.q.trim()
        ? req.query.q
        : undefined;
    const cursor =
      typeof req.query.cursor === 'string' && req.query.cursor.trim()
        ? req.query.cursor.trim()
        : undefined;
    const includeSpaces = req.query.spaces === 'true';
    const limit = parsePositiveInt(req.query.limit);
    if (req.query.limit !== undefined && req.query.limit !== '' && limit === undefined) {
      return res.status(400).json({ error: 'limit must be a positive integer' });
    }

    const filter = {
      ...(kind ? { kind } : {}),
      ...(workspaceRoot ? { workspaceRoot } : {}),
      ...(includeSubagents ? { includeSubagents: true } : {}),
      ...(q ? { q } : {}),
      ...(cursor ? { cursor } : {}),
      ...(limit !== undefined ? { limit } : {}),
    };

    let threads;
    let hasMore = false;
    let nextCursor: string | null = null;
    try {
      if (limit !== undefined || cursor || q) {
        const page = store.listThreadPage(filter);
        threads = page.threads;
        hasMore = page.hasMore;
        nextCursor = page.nextCursor;
      } else {
        threads = store.listThreads(filter);
      }
    } catch (error) {
      if (error instanceof InvalidThreadCursorError) {
        return res.status(400).json({ error: 'cursor is invalid' });
      }
      throw error;
    }

    const body: ThreadListResponse = {
      threads,
      hasMore,
      nextCursor,
      ...(includeSpaces ? { spaces: store.listThreadSpaces() } : {}),
    };
    return res.json(body);
  }));

  router.post(API_ROUTES['threads.create'].path, asyncRoute(async (req: Request, res: Response) => {
    const model =
      typeof req.body?.model === 'string' && req.body.model.trim()
        ? req.body.model.trim()
        : HOME_MODE.model;
    const title =
      typeof req.body?.title === 'string' && req.body.title.trim()
        ? req.body.title.trim()
        : 'New Chat';
    const provider = parseProviderId(req.body?.provider);
    const kind = parseThreadKind(req.body?.kind) ?? 'home';
    let workspaceRoot: string | undefined;
    if (isWorkspaceKind(kind)) {
      const raw =
        typeof req.body?.workspaceRoot === 'string' ? req.body.workspaceRoot : '';
      if (!raw.trim()) {
        return res
          .status(400)
          .json({ error: 'workspaceRoot is required for workspace threads' });
      }
      const resolved = await resolveWorkspaceDir(raw, service.config.homedir);
      if (!resolved.ok) return res.status(400).json({ error: resolved.error });
      const refused = await workspaceRefusal(service, resolved.root, isTokenClient(res));
      if (refused) return res.status(403).json(refused);
      workspaceRoot = resolved.root;
    }
    const store = await service.threads();
    const thread = await store.createThread(model, title, {
      ...(provider ? { provider } : {}),
      kind,
      workspaceRoot,
    });
    return res.status(201).json(thread);
  }));

  router.get(API_ROUTES['threads.get'].path, asyncRoute(async (req: Request, res: Response) => {
    const store = await service.threads();
    const thread = store.getThread(req.params.id);
    if (!thread) return res.status(404).json(THREAD_NOT_FOUND);
    const profile = thread.parentThreadId
      ? store.subagentProfile(req.params.id)
      : undefined;
    const detail: ThreadDetail = {
      ...thread,
      ...(profile ? { subagentProfile: profile } : {}),
      running: Boolean(service.runs.activeRun(req.params.id)),
    };
    return res.json(detail);
  }));

  router.patch(API_ROUTES['threads.update'].path, asyncRoute(async (req: Request, res: Response) => {
    const store = await service.threads();
    const body = req.body as {
      title?: string;
      model?: string;
      provider?: unknown;
      pinned?: boolean;
      kind?: ThreadKind;
      workspaceRoot?: unknown;
      contextWindowMode?: unknown;
    };
    const contextWindowMode = parseContextWindowMode(body.contextWindowMode);
    if (
      body.workspaceRoot !== undefined &&
      body.workspaceRoot !== null &&
      typeof body.workspaceRoot !== 'string'
    ) {
      return res.status(400).json({ error: 'workspaceRoot must be a string or null' });
    }
    let workspaceRoot = body.workspaceRoot as string | null | undefined;
    if (typeof workspaceRoot === 'string' && workspaceRoot.trim()) {
      const resolved = await resolveWorkspaceDir(workspaceRoot, service.config.homedir);
      if (!resolved.ok) return res.status(400).json({ error: resolved.error });
      const refused = await workspaceRefusal(service, resolved.root, isTokenClient(res));
      if (refused) return res.status(403).json(refused);
      workspaceRoot = resolved.root;
    }
    const kind = parseThreadKind(body.kind);
    const provider = parseProviderId(body.provider);
    const thread = store.updateThread(req.params.id, {
      ...(typeof body.title === 'string' ? { title: body.title } : {}),
      ...(typeof body.model === 'string' ? { model: body.model } : {}),
      ...(provider ? { provider } : {}),
      ...(typeof body.pinned === 'boolean' ? { pinned: body.pinned } : {}),
      ...(kind ? { kind } : {}),
      ...(workspaceRoot !== undefined ? { workspaceRoot } : {}),
      ...(contextWindowMode ? { contextWindowMode } : {}),
    });
    if (!thread) return res.status(404).json(THREAD_NOT_FOUND);
    return res.json(thread);
  }));

  router.delete(API_ROUTES['threads.delete'].path, asyncRoute(async (req: Request, res: Response) => {
    const deleted = await deleteThread(service, req.params.id);
    if (!deleted) return res.status(404).json(THREAD_NOT_FOUND);
    return res.json({ ok: true });
  }));

  router.get(API_ROUTES['threads.ledger'].path, asyncRoute(async (req: Request, res: Response) => {
    const store = await service.threads();
    const thread = store.getThread(req.params.id);
    if (!thread) return res.status(404).json(THREAD_NOT_FOUND);
    const messages = await store.toUiMessages(req.params.id);
    const envelopes = await store.readLedger(req.params.id, 0);
    const lastSeq = envelopes.at(-1)?.seq ?? 0;
    const lastUserSeq = store.lastUserSeq(envelopes);
    const snapshot = await store.readSnapshot(req.params.id);
    const plan = await store.readPlan(req.params.id);
    const lastRun = await readSettledLastRun(service, store, req.params.id);
    const activeRun = service.runs.activeRun(req.params.id);
    const queued = await store.readQueued(req.params.id);
    const ledger: LedgerResponse = {
      messages,
      lastSeq,
      ...(lastUserSeq !== undefined ? { lastUserSeq } : {}),
      snapshot,
      plan,
      ...(lastRun ? { lastRun } : {}),
      ...(activeRun ? { activeRun } : {}),
      ...(queued ? { queued } : {}),
      ...(isQueueStarting(req.params.id) ? { queueStarting: true as const } : {}),
    };
    return res.json(ledger);
  }));

  router.get(API_ROUTES['threads.artifact'].path, asyncRoute(async (req: Request, res: Response) => {
    const name = req.params.name;
    if (!isArtifactName(name)) return res.status(404).json({ error: 'Not found' });
    const store = await service.threads();
    if (!store.getThread(req.params.id)) return res.status(404).json(THREAD_NOT_FOUND);
    const file = await store.readArtifact(req.params.id, name);
    if (!file) return res.status(404).json({ error: 'Not found' });
    res.setHeader('Cache-Control', 'private, max-age=31536000, immutable');
    res.type(artifactMime(name) ?? 'application/octet-stream');
    return res.send(file);
  }));

  router.put(API_ROUTES['threads.queue'].path, asyncRoute(async (req: Request, res: Response) => {
    const request = parseQueuedRunRequest(req.body);
    if (typeof request === 'string') return res.status(400).json({ error: request });
    const result = await queueMessage(service, req.params.id, request);
    if (!result.ok) return res.status(result.reason === 'not_found' ? 404 : 400).json({ error: result.error });
    return res.json({ queued: result.queued });
  }));

  router.delete(API_ROUTES['threads.takeQueued'].path, asyncRoute(async (req: Request, res: Response) => {
    return res.json({ queued: await takeQueued(service, req.params.id) });
  }));

  router.post(API_ROUTES['threads.sendQueued'].path, asyncRoute(async (req: Request, res: Response) => {
    const raw = (req.body as { posture?: unknown } | undefined)?.posture;
    const sent = await sendQueuedNow(service, req.params.id, raw === undefined ? undefined : normalizeRunPosture(raw));
    if (!sent) return res.status(404).json({ error: 'Nothing is queued on this thread' });
    return res.json({ ok: true });
  }));

  router.get(API_ROUTES['threads.session'].path, asyncRoute(async (req: Request, res: Response) => {
    const trail = await buildSessionTrail(service, req.params.id);
    if (!trail) return res.status(404).json(THREAD_NOT_FOUND);
    return res.json(trail);
  }));

  router.get(API_ROUTES['threads.file'].path, asyncRoute(async (req: Request, res: Response) => {
    const store = await service.threads();
    const thread = store.getThread(req.params.id);
    if (!thread) return res.status(404).json(THREAD_NOT_FOUND);
    const requested = typeof req.query.path === 'string' ? req.query.path : '';
    const file = await workspaceFilePath(thread, requested);
    if (!file) return res.status(404).json({ error: 'No such file in this folder' });
    return sendDownload(res, file);
  }));

  router.get(API_ROUTES['threads.changes'].path, asyncRoute(async (req: Request, res: Response) => {
    const store = await service.threads();
    const thread = store.getThread(req.params.id);
    if (!thread) return res.status(404).json(THREAD_NOT_FOUND);
    const runIds = await threadRunIds(service, req.params.id, req.query.runIds);
    if (!thread.workspaceRoot || runIds.length === 0) {
      return res.json({ available: false, files: [], notCovered: CHECKPOINT_NOT_COVERED } satisfies RunChanges);
    }
    return res.json(await runChanges({ agentHome: service.home(), root: thread.workspaceRoot, runIds }));
  }));

  router.get(API_ROUTES['threads.changeDiff'].path, asyncRoute(async (req: Request, res: Response) => {
    const store = await service.threads();
    const thread = store.getThread(req.params.id);
    if (!thread?.workspaceRoot) return res.status(404).json(THREAD_NOT_FOUND);
    const file = typeof req.query.path === 'string' ? req.query.path : '';
    const runIds = await threadRunIds(service, req.params.id, req.query.runIds);
    if (!file || runIds.length === 0) return res.status(400).json({ error: 'runIds and path are required' });
    const diff = await runFileDiff({ agentHome: service.home(), root: thread.workspaceRoot, runIds, file });
    if (!diff) return res.status(404).json({ error: 'No snapshot exists for these runs' });
    return res.json(diff);
  }));

  router.post(API_ROUTES['threads.undoChanges'].path, asyncRoute(async (req: Request, res: Response) => {
    const store = await service.threads();
    const thread = store.getThread(req.params.id);
    if (!thread?.workspaceRoot) return res.status(404).json(THREAD_NOT_FOUND);
    if (service.runs.activeRun(req.params.id)) {
      return res.status(409).json({ error: 'Stop the running reply before undoing file changes.' });
    }
    const runIds = await threadRunIds(service, req.params.id, (req.body as { runIds?: unknown } | undefined)?.runIds);
    if (runIds.length === 0) return res.status(400).json({ error: 'runIds is required' });
    try {
      const result: RevertResult = await revertRuns({ agentHome: service.home(), root: thread.workspaceRoot, runIds });
      return res.json(result);
    } catch (error) {
      return res.status(409).json({ error: errorText(error) });
    }
  }));

  return router;
}
