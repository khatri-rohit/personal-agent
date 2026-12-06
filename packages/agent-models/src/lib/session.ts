/**
 * Where a thread sits right now, read by GET /threads/:id/session. A compact
 * host projection over the catalog, plain `git` on the workspace folder, and
 * checkpoint diffs — not a dump of runs, skills, or composer state. Nothing
 * here is stored: a rewind changes the ledger, and the next read says so.
 */
import {
  parseRunChanges,
  type FileChange,
  type RunChanges,
} from './checkpoint.js';
import { parseThreadKind, type ThreadKind } from './thread.js';

/** Folder identity for a workspace thread. Null on Home. */
export type WorkspaceRef = {
  /** Last path segment: the name people recognise. */
  name: string;
  /** Absolute folder path; the UI shortens it for display. */
  root: string;
};

/** Plain git state of the workspace folder, as `git` reports it right now. */
export type GitState = {
  /** Current branch name; null in a detached-HEAD repo (a sha is not a branch). */
  branch: string | null;
  /** Short HEAD sha; null when git cannot answer. */
  head: string | null;
  /** How many paths `status --porcelain` reports as changed or untracked. */
  dirty: number;
  /**
   * Origin, shortened for a HUD (`github.com/org/repo`). Null when origin
   * is unset or git cannot answer.
   */
  remote: string | null;
  /** Lines added in the working tree vs HEAD (tracked + bounded untracked). */
  added: number;
  /** Lines removed in the working tree vs HEAD. */
  removed: number;
};

/** The open pull request on this branch, when `gh` can see one. */
export type PullRequestRef = {
  number: number;
  url: string;
  title: string;
  /** Lines the PR adds vs its base; 0 when `gh` omitted them. */
  added: number;
  /** Lines the PR removes vs its base; 0 when `gh` omitted them. */
  removed: number;
};

/** GitHub-style line totals of the working tree vs HEAD. */
export type DiffOverview = {
  added: number;
  removed: number;
  files: number;
};

/**
 * Durable facts about a thread and its workspace, for the session card.
 * `git` is null when the folder is not a work tree. `diff` is null when
 * there are no added or removed lines. Context occupancy is live run
 * state — it is not in this payload.
 */
export type SessionTrail = {
  threadId: string;
  kind: ThreadKind;
  workspace: WorkspaceRef | null;
  git: GitState | null;
  pullRequest: PullRequestRef | null;
  /** Checkpoint files are not on this payload; the card shows git line totals. */
  changes: RunChanges;
  /** Working-tree +/−, plus the open PR's line totals when both exist. */
  diff: DiffOverview | null;
};

/** Last path segment of a workspace root, Windows or POSIX. */
export function workspaceNameFromRoot(root: string): string {
  const parts = root
    .replace(/[\\/]+$/, '')
    .split(/[\\/]/)
    .filter(Boolean);
  return parts.at(-1) ?? root;
}

/**
 * Strip the scheme and trailing `.git` so a remote fits on one HUD line.
 * `https://github.com/org/repo.git` and `git@github.com:org/repo.git` both
 * become `github.com/org/repo`.
 */
export function shortenGitRemote(url: string): string {
  const trimmed = url.trim().replace(/\.git$/i, '');
  const ssh = trimmed.match(/^git@([^:]+):(.+)$/);
  if (ssh) return `${ssh[1]}/${ssh[2]}`;
  try {
    const parsed = new URL(trimmed);
    return `${parsed.host}${parsed.pathname}`.replace(/\/$/, '');
  } catch {
    return trimmed;
  }
}

/** Sum per-file added/removed into the GitHub overview the card shows. */
export function diffOverview(files: readonly FileChange[]): DiffOverview {
  let added = 0;
  let removed = 0;
  for (const file of files) {
    added += file.added ?? 0;
    removed += file.removed ?? 0;
  }
  return { added, removed, files: files.length };
}

/** Trust boundary for `GET /threads/:id/session` at every client. */
export function parseSessionTrail(raw: unknown): SessionTrail | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  if (typeof value.threadId !== 'string' || !value.threadId) return null;
  const kind = parseThreadKind(value.kind);
  if (!kind) return null;
  const changes = parseRunChanges(value.changes);
  if (!changes) return null;
  const workspace = parseWorkspaceRef(value.workspace);
  if (value.workspace != null && !workspace) return null;
  const pullRequest = parsePullRequestRef(value.pullRequest);
  if (value.pullRequest != null && !pullRequest) return null;
  const diff = parseDiffOverview(value.diff);
  if (value.diff != null && !diff) return null;
  return {
    threadId: value.threadId,
    kind,
    workspace,
    git: parseGitState(value.git),
    pullRequest,
    changes,
    diff,
  };
}

export function parseGitState(raw: unknown): GitState | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  if (value.branch !== null && typeof value.branch !== 'string') return null;
  if (value.head !== null && typeof value.head !== 'string') return null;
  if (typeof value.dirty !== 'number' || !Number.isFinite(value.dirty))
    return null;
  if (typeof value.added !== 'number' || !Number.isFinite(value.added))
    return null;
  if (typeof value.removed !== 'number' || !Number.isFinite(value.removed))
    return null;
  if (value.remote != null && typeof value.remote !== 'string') return null;
  return {
    branch: value.branch,
    head: value.head,
    dirty: value.dirty,
    remote: value.remote ?? null,
    added: value.added,
    removed: value.removed,
  };
}

export function parseWorkspaceRef(raw: unknown): WorkspaceRef | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  if (typeof value.name !== 'string' || !value.name) return null;
  if (typeof value.root !== 'string' || !value.root) return null;
  return { name: value.name, root: value.root };
}

export function parsePullRequestRef(raw: unknown): PullRequestRef | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  if (typeof value.number !== 'number' || !Number.isFinite(value.number))
    return null;
  if (typeof value.url !== 'string' || !value.url) return null;
  if (typeof value.title !== 'string') return null;
  const added = value.added;
  const removed = value.removed;
  if (added != null && (typeof added !== 'number' || !Number.isFinite(added))) {
    return null;
  }
  if (
    removed != null &&
    (typeof removed !== 'number' || !Number.isFinite(removed))
  ) {
    return null;
  }
  return {
    number: value.number,
    url: value.url,
    title: value.title,
    added: added ?? 0,
    removed: removed ?? 0,
  };
}

export function parseDiffOverview(raw: unknown): DiffOverview | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  if (typeof value.added !== 'number' || !Number.isFinite(value.added))
    return null;
  if (typeof value.removed !== 'number' || !Number.isFinite(value.removed))
    return null;
  if (typeof value.files !== 'number' || !Number.isFinite(value.files))
    return null;
  return { added: value.added, removed: value.removed, files: value.files };
}
