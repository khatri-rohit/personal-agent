import { readFile } from 'node:fs/promises';

import { CHARS_PER_TOKEN, READ_WINDOW, RESTORE_FILES_MAX, type SnapshotFile } from '@agent/agent-models';

import { resolveWorkspacePath } from '../tools/workspace/path';

/**
 * Files put back at compaction (Workspace runs). A compaction replaces the
 * turns that held the agent's reads and edits with a summary, and the agent
 * then reads the files it was editing again before it can edit them. The
 * compaction breaks the cached prefix anyway, so adding the current
 * contents of the most recently edited files there costs window only, at
 * the one moment it costs no cache. Which files: the ones the compacted
 * turns changed, from the recorded facts (`changedFiles`), newest edit
 * first. How much: `restoreFilesTokens` (agent-models), at most
 * `RESTORE_FILES_MAX` files.
 */

/** Below this many tokens a file is not worth putting back. */
const RESTORE_MIN_TOKENS = 300;

/**
 * The files to put back, from texts already read (`paths` order: newest
 * edit last). Newest first until the budget runs out; the last one taken
 * may be clipped at a line end. Returned newest last. Pure.
 */
export function fitRestoredFiles(
  read: ReadonlyArray<{ path: string; content: string }>,
  maxTokens: number,
): SnapshotFile[] {
  let room = Math.floor(maxTokens * CHARS_PER_TOKEN);
  const minChars = RESTORE_MIN_TOKENS * CHARS_PER_TOKEN;
  const taken: SnapshotFile[] = [];
  for (const file of [...read].reverse()) {
    if (taken.length >= RESTORE_FILES_MAX || room < minChars) break;
    if (file.content.length <= room) {
      taken.push({ path: file.path, content: file.content });
      room -= file.content.length;
      continue;
    }
    const cut = file.content.lastIndexOf('\n', room);
    taken.push({ path: file.path, content: file.content.slice(0, cut > 0 ? cut : room), clipped: true });
    room = 0;
  }
  return taken.reverse();
}

/**
 * Read the files to put back from the workspace (inside its root only;
 * missing, binary or oversized files are skipped) and fit them to
 * `maxTokens`. `paths`: newest edit last. Empty without a workspace.
 */
export async function readRestoredFiles(
  root: string | undefined,
  paths: readonly string[],
  maxTokens: number,
): Promise<SnapshotFile[]> {
  if (!root || paths.length === 0 || maxTokens < RESTORE_MIN_TOKENS) return [];
  const read: Array<{ path: string; content: string }> = [];
  for (const path of paths.slice(-RESTORE_FILES_MAX)) {
    const resolved = await resolveWorkspacePath(root, path);
    if (!resolved.ok) continue;
    try {
      const bytes = await readFile(resolved.abs);
      if (bytes.length > READ_WINDOW.maxLoadBytes || bytes.includes(0)) continue;
      read.push({ path, content: bytes.toString('utf8') });
    } catch {
      // Deleted or unreadable since the edit: nothing to put back.
    }
  }
  return fitRestoredFiles(read, maxTokens);
}

/** A fence longer than any backtick run in the text, so the file cannot close it. */
function fenceFor(text: string): string {
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map((match) => match[0].length));
  return '`'.repeat(longest + 1);
}

const SECTION_HEADING = '# Files at compaction';

/**
 * A recap without the files section an earlier compaction appended: the
 * next compaction summarizes the recap and puts back its own files, so old
 * file contents are neither summarized nor carried forward.
 */
export function withoutRestoredFiles(text: string): string {
  const at = text.indexOf(`\n\n${SECTION_HEADING}\n`);
  return at >= 0 ? text.slice(0, at) : text;
}

/**
 * The prompt section for files put back at compaction. Later turns may have
 * changed them, so the section says to trust later edits over it.
 */
export function restoredFilesSection(files: readonly SnapshotFile[]): string {
  if (files.length === 0) return '';
  const blocks = files.map((file) => {
    const fence = fenceFor(file.content);
    const note = file.clipped ? ' (clipped: read_file for the rest)' : '';
    return `## ${file.path}${note}\n${fence}\n${file.content}\n${fence}`;
  });
  return [
    SECTION_HEADING,
    'Current contents of the files the compacted turns edited, read from disk when they were compacted (newest edit last). Edit from these without reading them again; an edit or read after this point is newer and wins.',
    ...blocks,
  ].join('\n\n');
}
