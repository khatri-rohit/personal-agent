/**
 * Checkpoints: what a workspace run changed on disk, and putting it
 * back. The host snapshots the folder before an Agent run and again when
 * it ends; these are the shapes the API returns about those snapshots.
 */

/** One file a run (or a set of runs) changed: added, modified or deleted. */
export type FileChange = {
  /** Workspace-relative, forward slashes. */
  path: string;
  status: 'added' | 'modified' | 'deleted';
  /** Lines added and removed; absent for binary files. */
  added?: number;
  removed?: number;
  /** A nested repository (its own `.git`): listed, never restored. */
  nestedRepo?: boolean;
};

/** `GET /threads/:id/changes?runIds=…`: the combined change of those runs. */
export type RunChanges = {
  /** False when no snapshot exists for one of the runs (Ask/Plan run, older run, snapshot failed). */
  available: boolean;
  files: FileChange[];
  /** What a snapshot never holds, so an undo cannot bring it back. */
  notCovered: string;
};

/** Outcome of putting files back (undo, or Restore on a retry or edit). */
export type RevertResult = {
  restored: string[];
  /** Changed again after the run (by you or a later run): left as they are. */
  conflicts: string[];
  /** Could not be written (locked by another program, permissions): left as they are. */
  failed: { path: string; error: string }[];
  /** Inside a nested repository: left as they are. */
  skipped: string[];
  /** Already as they were before the runs (undone earlier): nothing to do. */
  alreadyUndone: string[];
};

/** Paths the snapshot leaves out on purpose (besides the folder's own .gitignore). */
export const CHECKPOINT_EXCLUDES = ['node_modules/', '.venv/', 'venv/', '__pycache__/', '.next/', '.nx/'] as const;

export const CHECKPOINT_NOT_COVERED =
  "Files your .gitignore ignores, dependency and build folders (node_modules, .venv, .next, .nx), and anything outside this folder aren't snapshotted, so undo can't bring them back.";

/** A `FileChange` body, or null when it is not one. */
export function parseFileChange(raw: unknown): FileChange | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  if (typeof value.path !== 'string' || !value.path) return null;
  if (value.status !== 'added' && value.status !== 'modified' && value.status !== 'deleted') return null;
  return {
    path: value.path,
    status: value.status,
    ...(typeof value.added === 'number' ? { added: value.added } : {}),
    ...(typeof value.removed === 'number' ? { removed: value.removed } : {}),
    ...(value.nestedRepo === true ? { nestedRepo: true } : {}),
  };
}

/** A `RunChanges` body, or null when it is not one. */
export function parseRunChanges(raw: unknown): RunChanges | null {
  if (!raw || typeof raw !== 'object') return null;
  const value = raw as Record<string, unknown>;
  if (typeof value.available !== 'boolean') return null;
  if (typeof value.notCovered !== 'string') return null;
  if (!Array.isArray(value.files)) return null;
  const files: FileChange[] = [];
  for (const entry of value.files) {
    const file = parseFileChange(entry);
    if (!file) return null;
    files.push(file);
  }
  return { available: value.available, files, notCovered: value.notCovered };
}

/** One line for a toast after files were put back. */
export function revertSummary(result: RevertResult): string {
  const parts = [`${result.restored.length} file${result.restored.length === 1 ? '' : 's'} restored`];
  if (result.alreadyUndone.length > 0) parts.push(`${result.alreadyUndone.length} already undone`);
  if (result.conflicts.length > 0) {
    parts.push(`${result.conflicts.length} left as is because they changed since (${result.conflicts.slice(0, 3).join(', ')}${result.conflicts.length > 3 ? ', …' : ''})`);
  }
  if (result.failed.length > 0) {
    parts.push(`${result.failed.length} could not be written (${result.failed.slice(0, 3).map((f) => f.path).join(', ')})`);
  }
  if (result.skipped.length > 0) parts.push(`${result.skipped.length} inside a nested repository skipped`);
  return `${parts.join('; ')}.`;
}
