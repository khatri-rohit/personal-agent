/**
 * `read_file` tool: bounded windowed reads with line headers.
 */

import { readFile } from 'node:fs/promises';

import {
  BROWSER_LIMITS,
  imageMimeOf,
  imageSize,
  READ_WINDOW,
  type ToolContext,
} from '@agent/agent-models';

import { IMAGE_READ_PREFIX, READ_FILE_TRAITS } from '../traits';
import { WORKSPACE_GLOBAL, type Tool } from '../types';
import { asString, readCapped } from './fs';
import { resolveWorkspacePath } from './path';

export const readFileTool: Tool = {
  definition: {
    type: 'function',
    function: {
      name: 'read_file',
      description: `Read a text file, or look at an image (PNG, JPEG, WebP, GIF), inside the open workspace. Returns the whole file when it fits (up to ${READ_WINDOW.maxLines} lines / ${READ_WINDOW.maxChars} chars); larger files return a window from offset. Each line starts with its line number and a tab; the number and tab are not part of the file.`,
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
    let text: string | null;
    try {
      const { bytes, size } = await readCapped(resolved.abs);
      const mime = imageMimeOf(bytes);
      if (mime)
        return await readImage(
          { abs: resolved.abs, path: asString(args.path), mime, size },
          ctx,
        );
      text = decodeText(bytes);
    } catch (error) {
      const err = error as NodeJS.ErrnoException;
      if (err.code === 'ENOENT')
        return `File not found: ${asString(args.path)}`;
      return `Failed to read file: ${err.message}`;
    }
    if (text === null)
      return `Error: ${asString(args.path)} is a binary file, not text. To see what is in it, read it with a script (run_terminal).`;
    return formatFileRead(text, args.offset, args.limit);
  },
};

const BINARY_PROBE_BYTES = 8_000;

/** The file's text (UTF-8, or UTF-16 as Windows tools write it), or null for a binary file. */
function decodeText(bytes: Buffer): string | null {
  if (bytes[0] === 0xff && bytes[1] === 0xfe)
    return bytes.subarray(2).toString('utf16le');
  return bytes.subarray(0, BINARY_PROBE_BYTES).includes(0)
    ? null
    : bytes.toString('utf8');
}

async function readImage(
  file: { abs: string; path: string; mime: string; size: number },
  ctx: ToolContext,
): Promise<string> {
  const head = (note: string, dimensions = '') =>
    `${IMAGE_READ_PREFIX}${file.path}: ${file.mime}${dimensions}, ${file.size.toLocaleString('en-US')} bytes]\n${note}`;
  if (!ctx.showImage)
    return head('This model cannot see images. Say that nobody looked at it.');
  if (file.size > BROWSER_LIMITS.screenshotMaxBytes)
    return head(
      `Too large to show (the limit is ${BROWSER_LIMITS.screenshotMaxBytes.toLocaleString('en-US')} bytes). Write a smaller copy to look at.`,
    );
  const bytes = await readFile(file.abs);
  const size = imageSize(bytes);
  ctx.showImage(
    `data:${file.mime};base64,${bytes.toString('base64')}`,
    `File: ${file.path}`,
  );
  return head(
    'The image is shown to you after this result. Later turns do not have it.',
    size ? `, ${size.width}×${size.height}` : '',
  );
}

function numberingChars(total: number): number {
  let chars = 0;
  for (let n = 1; n <= total; n++) chars += String(n).length + 1;
  return chars;
}

export function formatFileRead(
  text: string,
  offsetRaw: unknown,
  limitRaw: unknown,
  toolName = 'read_file',
): string {
  const partial = Buffer.byteLength(text, 'utf8') >= READ_WINDOW.maxLoadBytes;
  const all = text.split('\n');

  const total = text.endsWith('\n') ? all.length - 1 : all.length;
  const of = `${total}${partial ? '+ (file larger than the 1 MB read window)' : ''}`;
  if (text.length === 0) return '[empty file]';

  const fitsWhole =
    !partial &&
    total <= READ_WINDOW.maxLines &&
    text.length + numberingChars(total) <= READ_WINDOW.maxChars;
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
    READ_WINDOW.maxLines,
    Math.max(requested, READ_WINDOW.minLines),
  );
  const start = offset - 1;
  const end = Math.min(total, start + limit);

  const first = `${offset}\t${all[start] ?? ''}`;
  if (first.length > READ_WINDOW.maxChars) {
    const next =
      offset < total ? `\n\n(continue with offset=${offset + 1})` : '';
    return `[line ${offset} of ${of}; line cut at ${READ_WINDOW.maxChars} chars]\n${first.slice(0, READ_WINDOW.maxChars)}${next}`;
  }

  const kept: string[] = [];
  let chars = 0;
  for (let i = start; i < end; i++) {
    const line = `${i + 1}\t${all[i] ?? ''}`;
    if (kept.length > 0 && chars + line.length + 1 > READ_WINDOW.maxChars)
      break;
    kept.push(line);
    chars += line.length + 1;
  }
  const last = start + kept.length;
  const header = `[lines ${offset}–${last} of ${of}]`;
  const footer =
    last < end
      ? `\n\n(${toolName} truncated at line ${last} of ${of} — continue with offset=${last + 1})`
      : last < total
        ? `\n\n(window ends at line ${last} of ${of} — continue with offset=${last + 1})`
        : '';
  return `${header}\n${kept.join('\n')}${footer}`;
}

const READ_NUMBER_RE = /^\s*\d+\t/;

export function stripReadNumbers(text: string): string | null {
  const lines = text.split('\n');
  const body = lines.filter((line) => line.trim().length > 0);
  if (body.length === 0 || !body.every((line) => READ_NUMBER_RE.test(line)))
    return null;
  return lines.map((line) => line.replace(READ_NUMBER_RE, '')).join('\n');
}
