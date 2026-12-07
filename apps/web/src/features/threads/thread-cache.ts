import type { Thread, ThreadSpace } from '@agent/agent-models';
import { isWorkspaceKind, workspaceRootKey } from '@agent/agent-models';
import {
  createThread as postThread,
  deleteThread,
  fetchThread,
  listThreads,
  patchThread,
} from '../../api/thread-client';
import { clearContextAnchor } from '../conversation/context-anchor';
import {
  getRecentThreadIds,
  HOME_RECENT_ID,
  removeRecentThread,
} from './recent-threads-store';
import { ensureWorkspaceInOrder } from './space-store';

/** First page under Home or a workspace folder. Matches the Show more step. */
export const SIDEBAR_THREAD_PAGE = 8;

type Listener = () => void;
type PageKey = string;

type PageState = {
  threads: Thread[];
  nextCursor: string | null;
  hasMore: boolean;
};

type CatalogTouchReason =
  'created' | 'patched' | 'deleted' | 'recency' | 'title';

const EMPTY_PAGE: PageState = { threads: [], nextCursor: null, hasMore: false };

let pages = new Map<PageKey, PageState>();
let spaces: ThreadSpace[] = [];
const byId = new Map<string, Thread>();
let snapshot: Thread[] = [];
let catalogQuery = '';
let loaded = false;
const inflight = new Map<PageKey, Promise<void>>();
const listeners = new Set<Listener>();

function emit(): void {
  snapshot = Array.from(byId.values());
  for (const listener of listeners) listener();
}

export function subscribeThreads(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getThreadsSnapshot(): Thread[] {
  return snapshot;
}

export function getThreadSpaces(): ThreadSpace[] {
  return spaces;
}

export function getThreadPage(key: PageKey): PageState {
  return pages.get(key) ?? EMPTY_PAGE;
}

export function homePageKey(query = catalogQuery): PageKey {
  const q = query.trim().toLowerCase();
  return q ? `home:q:${q}` : 'home';
}

export function workspacePageKey(root: string, query = catalogQuery): PageKey {
  const q = query.trim().toLowerCase();
  const id = workspaceRootKey(root);
  return q ? `ws:${id}:q:${q}` : `ws:${id}`;
}

function remember(thread: Thread): void {
  byId.set(thread.id, thread);
}

function forget(id: string): void {
  byId.delete(id);
}

function sortCatalog(threads: Thread[]): Thread[] {
  return [...threads].sort((left, right) => {
    const pin = Number(Boolean(right.pinned)) - Number(Boolean(left.pinned));
    if (pin !== 0) return pin;
    const time = right.updatedAt.localeCompare(left.updatedAt);
    if (time !== 0) return time;
    return right.id.localeCompare(left.id);
  });
}

function upsertInPage(key: PageKey, thread: Thread): void {
  const page = getThreadPage(key);
  const threads = sortCatalog([
    ...page.threads.filter((item) => item.id !== thread.id),
    thread,
  ]);
  pages.set(key, { ...page, threads });
}

function removeFromPages(id: string): void {
  for (const [key, page] of pages) {
    if (!page.threads.some((thread) => thread.id === id)) continue;
    pages.set(key, {
      ...page,
      threads: page.threads.filter((thread) => thread.id !== id),
    });
  }
}

async function fetchPage(
  key: PageKey,
  query: Parameters<typeof listThreads>[0],
  append: boolean,
): Promise<void> {
  const body = await listThreads(query);
  const incoming = body.threads ?? [];
  for (const thread of incoming) remember(thread);
  const previous = append ? getThreadPage(key).threads : [];
  const seen = new Set(previous.map((thread) => thread.id));
  const merged = [
    ...previous,
    ...incoming.filter((thread) => !seen.has(thread.id)),
  ];
  pages.set(key, {
    threads: merged,
    nextCursor: body.nextCursor ?? null,
    hasMore: Boolean(body.hasMore),
  });
  if (body.spaces) spaces = body.spaces;
  loaded = true;
  emit();
}

async function reloadSpaces(): Promise<void> {
  const body = await listThreads({
    limit: 1,
    kind: 'home',
    spaces: true,
  });
  if (body.spaces) {
    spaces = body.spaces;
    emit();
  }
}

function loadPage(
  key: PageKey,
  query: Parameters<typeof listThreads>[0],
  append: boolean,
): Promise<void> {
  const pending = inflight.get(key);
  if (pending) return pending;
  const run = fetchPage(key, query, append).finally(() => {
    inflight.delete(key);
  });
  inflight.set(key, run);
  return run;
}

async function hydrateRecentIds(): Promise<void> {
  const missing = getRecentThreadIds().filter(
    (id) => id !== HOME_RECENT_ID && !byId.has(id),
  );
  if (missing.length === 0) return;
  let changed = false;
  for (const id of missing) {
    try {
      const thread = await fetchThread(id);
      if (thread) {
        remember(thread);
        changed = true;
      } else {
        removeRecentThread(id);
      }
    } catch {
      // Leave the id; the next load retries.
    }
  }
  if (changed) emit();
}

async function loadHomeAndSpaces(): Promise<void> {
  const q = catalogQuery.trim() || undefined;
  await loadPage(
    homePageKey(),
    {
      limit: SIDEBAR_THREAD_PAGE,
      kind: 'home',
      spaces: true,
      ...(q ? { q } : {}),
    },
    false,
  );
  await hydrateRecentIds();
}

export function ensureThreadsLoaded(): void {
  if (loaded) return;
  void loadHomeAndSpaces().catch((error) => {
    console.error('Failed to load threads', error);
  });
}

export function areThreadsLoaded(): boolean {
  return loaded;
}

/** Replace the title search needle and reload Home + known workspace pages. */
export function setCatalogQuery(next: string): void {
  const q = next.trim();
  if (q === catalogQuery) return;
  catalogQuery = q;
  pages = new Map();
  emit();
  void loadHomeAndSpaces().catch((error) => {
    console.error('Failed to search threads', error);
  });
}

export function ensureWorkspacePage(
  root: string,
  options?: { ignoreQuery?: boolean },
): void {
  const q = options?.ignoreQuery ? '' : catalogQuery;
  const key = workspacePageKey(root, q);
  if (pages.has(key) || inflight.has(key)) return;
  const needle = q.trim() || undefined;
  void loadPage(
    key,
    {
      limit: SIDEBAR_THREAD_PAGE,
      kind: 'workspace',
      workspaceRoot: root,
      ...(needle ? { q: needle } : {}),
    },
    false,
  ).catch((error) => {
    console.error('Failed to load workspace threads', error);
  });
}

export function loadMoreThreads(key: PageKey, workspaceRoot?: string): void {
  const page = getThreadPage(key);
  if (!page.hasMore || !page.nextCursor || inflight.has(key)) return;
  const q = catalogQuery.trim() || undefined;
  const isHome = key === homePageKey() || key.startsWith('home:');
  void loadPage(
    key,
    {
      limit: SIDEBAR_THREAD_PAGE,
      cursor: page.nextCursor,
      ...(isHome ? { kind: 'home' as const } : { kind: 'workspace' as const }),
      ...(workspaceRoot ? { workspaceRoot } : {}),
      ...(q ? { q } : {}),
    },
    true,
  ).catch((error) => {
    console.error('Failed to load more threads', error);
  });
}

export async function catalogTouchId(id: string): Promise<void> {
  try {
    const thread = await fetchThread(id);
    if (thread) applyTouch(thread, 'recency');
  } catch (error) {
    console.error('Failed to refresh thread', error);
  }
}

export function applyTouch(thread: Thread, reason: CatalogTouchReason): void {
  if (reason === 'deleted') {
    forget(thread.id);
    removeFromPages(thread.id);
    emit();
    return;
  }
  remember(thread);
  if (!isWorkspaceKind(thread.kind)) {
    upsertInPage(homePageKey(), thread);
  } else if (thread.workspaceRoot) {
    upsertInPage(workspacePageKey(thread.workspaceRoot), thread);
  }
  emit();
}

export async function createThread(
  ...args: Parameters<typeof postThread>
): Promise<Thread> {
  const thread = await postThread(...args);
  if (thread.workspaceRoot) ensureWorkspaceInOrder(thread.workspaceRoot);
  applyTouch(thread, 'created');
  if (thread.workspaceRoot) {
    void reloadSpaces().catch(() => undefined);
  }
  return thread;
}

/** No request when the cached thread already has these values. */
export async function updateThread(
  id: string,
  changes: Parameters<typeof patchThread>[1],
): Promise<void> {
  const cached = byId.get(id);
  const unchanged =
    cached &&
    Object.entries(changes).every(
      ([key, value]) => cached[key as keyof Thread] === value,
    );
  if (unchanged) return;
  const thread = await patchThread(id, changes);
  applyTouch(thread, 'patched');
}

export async function removeThread(id: string): Promise<void> {
  const cached = byId.get(id);
  await deleteThread(id);
  removeRecentThread(id);
  clearContextAnchor(id);
  if (cached) applyTouch(cached, 'deleted');
  else {
    forget(id);
    removeFromPages(id);
    emit();
  }
  if (cached?.workspaceRoot) {
    void reloadSpaces().catch(() => undefined);
  }
}

/** @deprecated Use catalogTouchId; kept for call sites that must reload one row. */
export async function refreshThreads(): Promise<Thread[]> {
  await loadHomeAndSpaces();
  return getThreadsSnapshot();
}
