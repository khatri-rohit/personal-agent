import type { ContextWindowMode } from './context.js';

/**
 * A conversation thread. The top-level durable entity.
 *
 * Owned by the API host catalog. The web UI is a client of /api/agent/threads.
 */
export const CHAT_TITLE_MIN_WORDS = 5;
export const CHAT_TITLE_MAX_WORDS = 7;

/** Keep titles short for sidebar and header; enforces a max word count. */
export function clampChatTitle(title: string, fallback = 'New Chat'): string {
  // Titles often come from a pasted first message: drop markdown syntax
  // (a leading "# ", "> ", "- ", bold/code markers) so it never shows raw.
  const plain = title
    .replace(/^[\s#>*+-]+/, '')
    .replace(/\*\*|__|`/g, '');
  const words = plain.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return fallback;
  return words.slice(0, CHAT_TITLE_MAX_WORDS).join(' ');
}

/**
 * Binding, not a product mode. Home = no folder. Workspace = bound to a folder.
 * Legacy catalog values `research` / `coding` normalize to these.
 */
export type ThreadKind = 'home' | 'workspace';

/** Accept stored or client values, including pre-rename research/coding. */
export function normalizeThreadKind(value: unknown): ThreadKind {
  if (value === 'workspace' || value === 'coding') return 'workspace';
  return 'home';
}

/**
 * Validate then normalize a thread kind from untrusted input (request body).
 * Returns undefined for values outside the accept-list, so callers can skip
 * the field instead of defaulting unknown input to home.
 */
export function parseThreadKind(value: unknown): ThreadKind | undefined {
  if (
    value === 'home' ||
    value === 'workspace' ||
    value === 'research' ||
    value === 'coding'
  ) {
    return normalizeThreadKind(value);
  }
  return undefined;
}

export function isWorkspaceKind(kind: ThreadKind | undefined): boolean {
  return kind === 'workspace';
}

/** Strip trailing slashes and unify separators. Display form, not a compare key. */
export function normalizeWorkspaceRoot(root: string): string {
  return root.trim().replace(/[\\/]+$/, '').replace(/\\/g, '/');
}

/** Case-insensitive identity for grouping and memory files. */
export function workspaceRootKey(root: string): string {
  return normalizeWorkspaceRoot(root).toLowerCase();
}

export function sameWorkspaceRoot(
  left: string | null | undefined,
  right: string | null | undefined,
): boolean {
  if (!left || !right) return false;
  return workspaceRootKey(left) === workspaceRootKey(right);
}

export interface Thread {
  id: string;
  title: string;
  model: string;
  createdAt: string;
  updatedAt: string;
  /** Pinned threads stay at the top of the sidebar (by updatedAt among pins). */
  pinned?: boolean;
  /** Home vs workspace. Omitted/legacy rows normalize to home. */
  kind?: ThreadKind;
  /** Absolute workspace folder when kind is workspace. */
  workspaceRoot?: string;
  /** Parent thread when this thread is a sub-agent. Absent = top-level. */
  parentThreadId?: string;
  /** Parent run that spawned this sub-agent thread. */
  parentRunId?: string;
  /** Context window policy. Absent = default (260k cap). */
  contextWindowMode?: ContextWindowMode;
}

/**
 * One thread as `GET /threads/:id` returns it: the catalog row plus facts
 * the host knows live. Lists stay plain `Thread`.
 */
export interface ThreadDetail extends Thread {
  /** Sub-agent profile (explore, review, advisor, a user agent). */
  subagentProfile?: string;
  /** True while a run is active on this thread in the host process. */
  running?: boolean;
}

/**
 * One workspace folder in the sidebar when its threads are not fetched.
 * `threadCount` is top-level threads only (no sub-agents).
 */
export interface ThreadSpace {
  workspaceRoot: string;
  updatedAt: string;
  threadCount: number;
}

/**
 * `GET /threads` body. `threads` stays the list. Cursor fields are additive:
 * omitted limit still means the full matching set (`hasMore` false).
 */
export interface ThreadListResponse {
  threads: Thread[];
  nextCursor?: string | null;
  hasMore?: boolean;
  /** Folder rows without thread bodies; present when `spaces=true`. */
  spaces?: ThreadSpace[];
}
