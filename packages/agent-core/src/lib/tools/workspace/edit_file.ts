import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { EDIT_FILE_TRAITS } from '../traits';
import type { Tool } from '../types';
import { WORKSPACE_GLOBAL } from '../types';
import { asString } from './fs';
import { resolveWorkspacePath } from './path';
import { stripReadNumbers } from './read_file';

function replaceOnce(
  haystack: string,
  needle: string,
  replacement: string,
): string {
  const index = haystack.indexOf(needle);
  if (index < 0) return haystack;
  return (
    haystack.slice(0, index) +
    replacement +
    haystack.slice(index + needle.length)
  );
}

const EDIT_HUNK_MAX_CHARS = 1_200;

function lineCount(text: string): number {
  if (text.length === 0) return 0;
  return text.split('\n').length;
}

function clipHunk(text: string): string {
  if (text.length <= EDIT_HUNK_MAX_CHARS) return text;
  return `${text.slice(0, EDIT_HUNK_MAX_CHARS)}\n(hunk truncated)`;
}

function formatEditReport(input: {
  action: 'created' | 'patched';
  relPath: string;
  before: string;
  after: string;
  removed?: string;
  added?: string;
  /** One line on what edit_file corrected in the call (e.g. stripped read numbers). */
  note?: string;
}): string {
  const beforeLines = lineCount(input.before);
  const afterLines = lineCount(input.after);
  const delta = afterLines - beforeLines;
  const deltaLabel =
    delta === 0 ? '0' : delta > 0 ? `+${delta}` : String(delta);
  const header = [
    `${input.action === 'created' ? 'Created' : 'Patched'} ${input.relPath}`,
    input.action === 'created'
      ? 'uniqueness: n/a (created)'
      : 'uniqueness: ok (1 match)',
    `lines: ${beforeLines} → ${afterLines} (${deltaLabel})`,
    `bytes: ${Buffer.byteLength(input.before)} → ${Buffer.byteLength(input.after)}`,
    ...(input.note ? [input.note] : []),
  ];
  if (input.action === 'created') {
    return `${header.join('\n')}\n\n--- added ---\n${clipHunk(input.after)}`;
  }
  return `${header.join('\n')}\n\n--- removed ---\n${clipHunk(input.removed ?? '')}\n\n--- added ---\n${clipHunk(input.added ?? '')}`;
}

/**
 * The file's text when it is valid UTF-8, else null. Strict: Node's default
 * decoding turns Latin-1 bytes into U+FFFD, and writing that back destroys
 * the original characters. A UTF-8 BOM is kept (written back as it was).
 */
function decodeUtf8Strict(bytes: Buffer): string | null {
  try {
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
      bytes,
    );
  } catch {
    return null;
  }
}

/**
 * The span edit_file matches: oldText as given when it is in the file;
 * otherwise, when oldText was pasted with read_file's line numbers and the
 * span without them is in the file, the stripped span (and newText stripped
 * too when all its lines carry numbers). The raw span wins, so a file whose
 * own lines look like `12\t…` (TSV) is matched as written.
 */
function spanWithoutReadNumbers(
  oldText: string,
  newText: string,
  count: (span: string) => number,
): { oldText: string; newText: string; note?: string } {
  if (count(oldText) > 0) return { oldText, newText };
  const old = stripReadNumbers(oldText);
  if (old === null || count(old) === 0) return { oldText, newText };
  const replacement = stripReadNumbers(newText);
  return {
    oldText: old,
    newText: replacement ?? newText,
    note:
      replacement === null
        ? 'note: removed read_file line numbers from oldText'
        : 'note: removed read_file line numbers from oldText and newText',
  };
}

/** edit_file results start with "Created" or "Patched" on success (see the change report above). */
export function isEditSuccess(result: string): boolean {
  return result.startsWith('Created') || result.startsWith('Patched');
}

export const editFileTool: Tool = {
  definition: {
    type: 'function',
    function: {
      name: 'edit_file',
      description:
        'Create or patch a file in the workspace. Patches require a unique oldText span (matches exactly once).',
      parameters: {
        type: 'object',
        properties: {
          path: {
            type: 'string',
            description: 'Path relative to the workspace root.',
          },
          oldText: {
            type: 'string',
            description:
              'Exact unique span to replace. Omit only when creating a new file.',
          },
          newText: {
            type: 'string',
            description: 'Replacement text, or full contents when creating.',
          },
        },
        required: ['path', 'newText'],
        additionalProperties: false,
      },
    },
  },
  guidance: {
    whenToUse: ['You need to change or create a file in the open project.'],
    whenNotToUse: [
      'You have not read the file and cannot quote a unique span.',
      'The path is not in the working set from glob, grep, or a prior read.',
    ],
    usage: [
      'For existing files, oldText must match exactly once. Copy it from read_file without the line-number prefixes.',
      'For a new file, omit oldText and pass newText as the full contents.',
      'The result is a change report (path, created or patched, line/byte delta, hunk). Read it before the next step.',
    ],
  },
  availability: WORKSPACE_GLOBAL,
  traits: EDIT_FILE_TRAITS,
  risk: 'write',
  // newText/oldText would swamp the label; path and intent say enough.
  previewArgs: (args) => ({
    path: typeof args.path === 'string' ? args.path : '',
    intent:
      typeof args.oldText === 'string' && args.oldText.length > 0
        ? 'patch'
        : 'create',
  }),
  classify: (result) => ({ outcome: isEditSuccess(result) ? 'ok' : 'error' }),
  execute: async (args, ctx) => {
    const resolved = await resolveWorkspacePath(
      ctx.workspaceRoot,
      asString(args.path),
    );
    if (!resolved.ok) return resolved.error;
    const newText = asString(args.newText);
    const oldText = asString(args.oldText);
    const relPath = asString(args.path);
    let existing: string | null = null;
    try {
      const bytes = await readFile(resolved.abs);
      existing = decodeUtf8Strict(bytes);
      if (existing === null) {
        return `Not edited: ${relPath} is not UTF-8 text (it may be Latin-1, Windows-1252, UTF-16 or binary). Saving it through edit_file would corrupt its non-ASCII characters. Leave this file as it is, or tell the user it needs converting to UTF-8 first.`;
      }
    } catch (error) {
      const err = error as NodeJS.ErrnoException;
      if (err.code !== 'ENOENT') {
        return `Failed to read file: ${err.message}`;
      }
    }

    if (existing === null) {
      if (oldText) return 'File not found; omit oldText to create it';
      await mkdir(path.dirname(resolved.abs), { recursive: true });
      await writeFile(resolved.abs, newText, 'utf8');
      return formatEditReport({
        action: 'created',
        relPath,
        before: '',
        after: newText,
      });
    }

    if (!oldText) {
      return 'oldText is required to patch an existing file (must match exactly once)';
    }
    // EOL-flexible match: the model's span may use LF while the file on disk
    // is CRLF (git autocrlf). Match on normalized text, splice in the file's
    // own EOL style so the edit never rewrites line endings.
    const hasCrlf = existing.includes('\r\n');
    // Detect a bare LF that is not part of a CRLF pair (mixed line endings).
    const hasBareLf = hasCrlf
      ? existing.replace(/\r\n/g, '').includes('\n')
      : existing.includes('\n');
    // Mixed-EOL file: normalizing then re-expanding would rewrite every line
    // to one style. Fall back to exact match on the original string.
    if (hasCrlf && hasBareLf) {
      const span = spanWithoutReadNumbers(
        oldText,
        newText,
        (text) => existing.split(text).length - 1,
      );
      const exactCount = existing.split(span.oldText).length - 1;
      if (exactCount === 0) {
        return `oldText span not found in ${relPath}. Re-read the file and copy an exact unique span.`;
      }
      if (exactCount > 1) {
        return `oldText span matches ${exactCount} times in ${relPath}. Re-read the file and use a longer unique span.`;
      }
      const next = replaceOnce(existing, span.oldText, span.newText);
      await writeFile(resolved.abs, next, 'utf8');
      return formatEditReport({
        action: 'patched',
        relPath,
        before: existing,
        after: next,
        removed: span.oldText,
        added: span.newText,
        note: span.note,
      });
    }
    const fileEol = hasCrlf ? '\r\n' : '\n';
    const normalized = existing.replace(/\r\n/g, '\n');
    const span = spanWithoutReadNumbers(
      oldText.replace(/\r\n/g, '\n'),
      newText.replace(/\r\n/g, '\n'),
      (text) => normalized.split(text).length - 1,
    );
    const normalizedOld = span.oldText;
    const normalizedNew = span.newText;
    const count = normalized.split(normalizedOld).length - 1;
    if (count === 0) {
      return `oldText span not found in ${relPath}. Re-read the file and copy an exact unique span.`;
    }
    if (count > 1) {
      return `oldText span matches ${count} times in ${relPath}. Re-read the file and use a longer unique span.`;
    }
    const next = replaceOnce(normalized, normalizedOld, normalizedNew).replace(
      /\n/g,
      fileEol,
    );
    await writeFile(resolved.abs, next, 'utf8');
    return formatEditReport({
      action: 'patched',
      relPath,
      before: existing,
      after: next,
      removed: normalizedOld,
      added: normalizedNew,
      note: span.note,
    });
  },
};
