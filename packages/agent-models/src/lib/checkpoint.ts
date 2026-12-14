/**
 * Workspace checkpoint API shapes: what Agent runs changed on disk and undo results.
 */

export type FileChange = {
  path: string;
  status: 'added' | 'modified' | 'deleted';
  added?: number;
  removed?: number;
  nestedRepo?: boolean;
};

export type RunChanges = {
  available: boolean;
  files: FileChange[];
  notCovered: string;
};

export type RevertResult = {
  restored: string[];
  conflicts: string[];
  failed: { path: string; error: string }[];
  skipped: string[];
  alreadyUndone: string[];
};

export const CHECKPOINT_EXCLUDES = ['node_modules/', '.venv/', 'venv/', '__pycache__/', '.next/', '.nx/'] as const;

export const CHECKPOINT_NOT_COVERED =
  "Files your .gitignore ignores, dependency and build folders (node_modules, .venv, .next, .nx), and anything outside this folder aren't snapshotted, so undo can't bring them back.";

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
