import { READ_FILE_TRAITS } from '../traits';
import type { Tool } from '../types';
import { WORKSPACE_GLOBAL } from '../types';
import { asString, readTextCapped } from './fs';
import {
  WORKSPACE_READ_MAX_CHARS,
  WORKSPACE_READ_MAX_LINES,
  WORKSPACE_READ_MAX_LOAD_BYTES,
  WORKSPACE_READ_MIN_LINES,
} from './limits';
import { resolveWorkspacePath } from './path';

export const readFileTool: Tool = {
  definition: {
    type: 'function',
    function: {
      name: 'read_file',
      description: `Read a text file inside the open workspace. Returns the whole file when it fits (up to ${WORKSPACE_READ_MAX_LINES} lines / ${WORKSPACE_READ_MAX_CHARS} chars); larger files return a window from offset. Each line starts with its line number and a tab; the number and tab are not part of the file.`,
      parameters: {
        type: 'object',
        properties: {
          path: {
            type: 'string',
            description: 'Path relative to the workspace root.',
          },
          offset: {
            type: 'integer',
            description: '1-based start line. Default 1.',
          },
          limit: {
            type: 'integer',
            description: 'Max lines to return.',
          },
        },
        required: ['path'],
        additionalProperties: false,
      },
    },
  },
  guidance: {
    whenToUse: [
      'You need the contents of a known file before editing or answering.',
    ],
    whenNotToUse: ['The file is outside the open folder — that is blocked.'],
    usage: [
      'Pass a relative path from glob/grep.',
      'Read before edit_file so oldText is a unique span from this file.',
      'Output starts with [lines a–b of N]; it is not file content. A cut read names the offset to continue from.',
      'Each line is numbered (`12<tab>text`, like cat -n): cite path:line from that number. The number and tab are not part of the file; leave them out of edit_file oldText/newText.',
      'Read the whole file: omit offset and limit. A file that fits is returned whole anyway, so slices only add calls.',
      'Only for a file larger than the window: grep for the anchor line (grep returns path:line), then read from that offset.',
    ],
  },
  availability: WORKSPACE_GLOBAL,
  traits: READ_FILE_TRAITS,
  risk: 'read',
  stage: 'read',
  execute: async (args, ctx) => {
    const resolved = await resolveWorkspacePath(
      ctx.workspaceRoot,
      asString(args.path),
    );
    if (!resolved.ok) return resolved.error;
    let text: string;
    try {
      text = await readTextCapped(resolved.abs);
    } catch (error) {
      const err = error as NodeJS.ErrnoException;
      if (err.code === 'ENOENT')
        return `File not found: ${asString(args.path)}`;
      return `Failed to read file: ${err.message}`;
    }
    return formatFileRead(text, args.offset, args.limit);
  },
};

/** Chars the `${n}\t` prefixes add to lines 1..total. */
function numberingChars(total: number): number {
  let chars = 0;
  for (let n = 1; n <= total; n++) chars += String(n).length + 1;
  return chars;
}

/**
 * read_file result: a `[lines a–b of N]` header, then the lines, each with
 * its absolute line number and a tab (`12\tconst x = 1;`, like `cat -n`).
 * Models cite `path:line` from what they read; counting lines by hand in an
 * unnumbered window put citations off by tens to hundreds of lines. edit_file
 * strips pasted prefixes (see stripReadNumbers). Cuts on a line boundary and
 * names the offset to continue from. WORKSPACE_READ_MAX_CHARS bounds the
 * numbered text, so the live cap (liveResultCapChars) never cuts it again.
 *
 * The unit of a read is the file: when the whole file fits the read window
 * (WORKSPACE_READ_MAX_LINES lines and WORKSPACE_READ_MAX_CHARS chars) it is
 * returned whole, whatever offset/limit asked for. Slicing a file that fits
 * only multiplies model calls (each re-sends the prompt) for no saving.
 */
export function formatFileRead(
  text: string,
  offsetRaw: unknown,
  limitRaw: unknown,
): string {
  const partial =
    Buffer.byteLength(text, 'utf8') >= WORKSPACE_READ_MAX_LOAD_BYTES;
  const all = text.split('\n');
  // A trailing newline ends the last line; it does not start another.
  const total = text.endsWith('\n') ? all.length - 1 : all.length;
  const of = `${total}${partial ? '+ (file larger than the 1 MB read window)' : ''}`;
  if (text.length === 0) return '[empty file]';

  const fitsWhole =
    !partial &&
    total <= WORKSPACE_READ_MAX_LINES &&
    text.length + numberingChars(total) <= WORKSPACE_READ_MAX_CHARS;
  const askedOffset =
    typeof offsetRaw === 'number' && offsetRaw > 1 ? Math.floor(offsetRaw) : 1;
  const offset = fitsWhole ? 1 : askedOffset;
  if (offset > total) {
    return `[offset ${offset} is past end of file (${of} lines)]`;
  }
  const requested =
    !fitsWhole && typeof limitRaw === 'number' && limitRaw > 0
      ? Math.floor(limitRaw)
      : total;
  const limit = Math.min(
    WORKSPACE_READ_MAX_LINES,
    Math.max(requested, WORKSPACE_READ_MIN_LINES),
  );
  const start = offset - 1;
  const end = Math.min(total, start + limit);

  const first = `${offset}\t${all[start] ?? ''}`;
  if (first.length > WORKSPACE_READ_MAX_CHARS) {
    const next =
      offset < total ? `\n\n(continue with offset=${offset + 1})` : '';
    return `[line ${offset} of ${of}; line cut at ${WORKSPACE_READ_MAX_CHARS} chars]\n${first.slice(0, WORKSPACE_READ_MAX_CHARS)}${next}`;
  }

  const kept: string[] = [];
  let chars = 0;
  for (let i = start; i < end; i++) {
    const line = `${i + 1}\t${all[i] ?? ''}`;
    if (kept.length > 0 && chars + line.length + 1 > WORKSPACE_READ_MAX_CHARS)
      break;
    kept.push(line);
    chars += line.length + 1;
  }
  const last = start + kept.length;
  const header = `[lines ${offset}–${last} of ${of}]`;
  const footer =
    last < end
      ? `\n\n(read_file truncated at line ${last} of ${of} — continue with offset=${last + 1})`
      : last < total
        ? `\n\n(window ends at line ${last} of ${of} — continue with offset=${last + 1})`
        : '';
  return `${header}\n${kept.join('\n')}${footer}`;
}

/** The `12\t` prefix read_file puts on each line. */
const READ_NUMBER_RE = /^\s*\d+\t/;

/**
 * `text` without read_file's line-number prefixes, when every non-empty line
 * carries one (a span pasted from a numbered read); otherwise null.
 */
export function stripReadNumbers(text: string): string | null {
  const lines = text.split('\n');
  const body = lines.filter((line) => line.trim().length > 0);
  if (body.length === 0 || !body.every((line) => READ_NUMBER_RE.test(line)))
    return null;
  return lines.map((line) => line.replace(READ_NUMBER_RE, '')).join('\n');
}
