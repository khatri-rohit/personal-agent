/**
 * The one door for attached files that are not images: any file in, its text
 * out, or why it cannot be read. Nothing behind it knows about the composer.
 */
import {
  MAX_UPLOAD_TEXT_BYTES,
  utf8Bytes,
  type UploadSource,
} from '@agent/agent-models';

import { decodeText } from './decode-text';

export type ReadFileOptions = {
  signal: AbortSignal;
  /** What is being done now, for the chip: "Reading page 4 of 12". */
  onProgress: (what: string) => void;
};

export type ReadFileResult =
  | { ok: true; source: UploadSource; text: string }
  | { ok: false; reason: string };

const MAX_FILE_BYTES = 25 * 1024 * 1024;

type FileKind =
  'pdf' | 'word' | 'excel' | 'powerpoint' | 'old-office' | 'other';

/**
 * The kind of a file from its content: a wrong extension does not matter. An
 * Office file is a zip, and the names of a zip's parts are plain text in it.
 */
export function fileKind(bytes: Uint8Array): FileKind {
  const head = String.fromCharCode(...bytes.subarray(0, 1024));
  if (head.includes('%PDF-')) return 'pdf';
  if (head.startsWith('\xd0\xcf\x11\xe0')) return 'old-office';
  if (!head.startsWith('PK\x03\x04')) return 'other';
  const parts = new TextDecoder('latin1').decode(bytes);
  if (parts.includes('word/document')) return 'word';
  if (parts.includes('xl/workbook')) return 'excel';
  if (parts.includes('ppt/presentation')) return 'powerpoint';
  return 'other';
}

export async function readFile(
  file: File,
  options: ReadFileOptions,
): Promise<ReadFileResult> {
  if (file.size > MAX_FILE_BYTES)
    return { ok: false, reason: 'It is larger than 25 MB.' };
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(await file.arrayBuffer());
  } catch {
    return {
      ok: false,
      reason: 'It could not be opened. A folder cannot be attached.',
    };
  }
  options.signal.throwIfAborted();
  const read = await convert(bytes, options);
  options.signal.throwIfAborted();
  if (!read.ok) return read;
  if (read.text.trim() === '')
    return { ok: false, reason: 'There is no text in it.' };
  if (utf8Bytes(read.text) > MAX_UPLOAD_TEXT_BYTES)
    return {
      ok: false,
      reason: 'It has more than 1 MB of text. Attach the part you need.',
    };
  return read;
}

/** The PDF and Word libraries are large, so each loads with the first such file. */
/* eslint-disable no-restricted-syntax */
const pdfReader = () => import('./pdf');
const wordReader = () => import('./word');
/* eslint-enable no-restricted-syntax */

async function convert(
  bytes: Uint8Array,
  options: ReadFileOptions,
): Promise<ReadFileResult> {
  switch (fileKind(bytes)) {
    case 'pdf':
      return (await pdfReader()).readPdf(bytes, options);
    case 'word':
      return (await wordReader()).readWord(bytes);
    case 'excel':
      return {
        ok: false,
        reason:
          'Excel files are not supported. Save the sheet as CSV and attach that.',
      };
    case 'powerpoint':
      return {
        ok: false,
        reason:
          'PowerPoint files are not supported. Save it as PDF and attach that.',
      };
    case 'old-office':
      return {
        ok: false,
        reason:
          'This is an old Office file. Save it as .docx or PDF and attach that.',
      };
    case 'other': {
      const text = decodeText(bytes);
      return text === null
        ? { ok: false, reason: 'It is not a text file.' }
        : { ok: true, source: { kind: 'text' }, text };
    }
  }
}
