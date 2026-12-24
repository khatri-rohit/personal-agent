/**
 * Files the user attaches. The chat page turns every file into text, so the
 * server and the model only meet text, and where it came from.
 */
import { READ_WINDOW } from './harness-limits';

export type UploadSource =
  | { kind: 'text' }
  | { kind: 'word' }
  /** `ocrPages`: the pages (from 1) that had no text of their own and were read by OCR. */
  | { kind: 'pdf'; pages: number; ocrPages: number[] };

/** On its way: made by the page, taken by admission. */
export type UploadDraft = {
  type: 'upload';
  id: string;
  name: string;
  source: UploadSource;
  text: string;
};

/** Stored: what the ledger, the prompt and the page keep. The text is the thread's blob `sha256`. */
export type UploadAttachment = {
  type: 'upload';
  id: string;
  name: string;
  source: UploadSource;
  sha256: string;
  chars: number;
  lines: number;
};

export const MAX_UPLOADS = 6;
/** One file's text. `read_attachment` loads a file whole, as `read_file` does. */
export const MAX_UPLOAD_TEXT_BYTES = READ_WINDOW.maxLoadBytes - 1;
/** All file text of one message: an unsent draft must fit in the browser's storage. */
export const MAX_UPLOADS_TEXT_BYTES = 2 * MAX_UPLOAD_TEXT_BYTES;

const NAME_MAX_CHARS = 200;
const ID_CHARS = 12;

/** How the model names a stored file to `read_attachment`. */
export function uploadFileId(upload: Pick<UploadAttachment, 'sha256'>): string {
  return upload.sha256.slice(0, ID_CHARS);
}

export function textLines(text: string): number {
  if (text === '') return 0;
  return text.split('\n').length - (text.endsWith('\n') ? 1 : 0);
}

/** 2, 3, 4, 7 → "2–4, 7" */
export function pageList(pages: readonly number[]): string {
  const ranges: [number, number][] = [];
  for (const page of pages) {
    const last = ranges.at(-1);
    if (last && page === last[1] + 1) last[1] = page;
    else ranges.push([page, page]);
  }
  return ranges
    .map(([from, to]) => (from === to ? `${from}` : `${from}–${to}`))
    .join(', ');
}

/** One line of prompt about a stored file: what it is, how to read it, and whether to trust its numbers. */
export function describeUpload(upload: UploadAttachment): string {
  const { source } = upload;
  const facts = [
    ...(source.kind === 'word' ? ['Word file'] : []),
    ...(source.kind === 'pdf'
      ? [`PDF, ${source.pages} page${source.pages === 1 ? '' : 's'}`]
      : []),
    `${upload.lines} line${upload.lines === 1 ? '' : 's'}`,
    `${upload.chars} characters`,
  ];
  const scanned =
    source.kind === 'pdf' && source.ocrPages.length > 0
      ? `. Page${source.ocrPages.length > 1 ? 's' : ''} ${pageList(source.ocrPages)} read from a scan by OCR: words and numbers there can be wrong`
      : '';
  return `"${upload.name}" (${facts.join(', ')}; file_id ${uploadFileId(upload)})${scanned}`;
}

function parseSource(raw: unknown): UploadSource | null {
  if (!raw || typeof raw !== 'object') return null;
  const source = raw as Record<string, unknown>;
  if (source.kind === 'text' || source.kind === 'word')
    return { kind: source.kind };
  const { pages, ocrPages } = source;
  if (
    source.kind !== 'pdf' ||
    typeof pages !== 'number' ||
    !Number.isInteger(pages) ||
    pages < 1 ||
    !Array.isArray(ocrPages) ||
    ocrPages.length > pages ||
    !ocrPages.every(
      (page) => Number.isInteger(page) && page >= 1 && page <= pages,
    )
  )
    return null;
  return { kind: 'pdf', pages, ocrPages };
}

/** One upload of a request body: a new file with its text, or a file this chat already has. A string is the refusal. */
export function parseUpload(
  a: Record<string, unknown>,
): UploadDraft | UploadAttachment | string {
  const source = parseSource(a.source);
  const name =
    typeof a.name === 'string'
      ? a.name
          // eslint-disable-next-line no-control-regex
          .replace(/[\u0000-\u001f\u007f"]+/g, ' ')
          .trim()
          .slice(0, NAME_MAX_CHARS)
      : '';
  if (typeof a.id !== 'string' || !name || !source)
    return 'invalid file attachment';
  const file = { type: 'upload' as const, id: a.id, name, source };
  if (typeof a.text === 'string') {
    if (a.text.trim() === '') return `"${name}" is empty`;
    if (utf8Bytes(a.text) > MAX_UPLOAD_TEXT_BYTES)
      return `"${name}" has more than 1 MB of text`;
    return { ...file, text: a.text };
  }
  if (typeof a.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(a.sha256))
    return 'invalid file attachment';
  return {
    ...file,
    sha256: a.sha256,
    chars: typeof a.chars === 'number' ? a.chars : 0,
    lines: typeof a.lines === 'number' ? a.lines : 0,
  };
}

export function utf8Bytes(text: string): number {
  return new TextEncoder().encode(text).length;
}
