/** A PDF as text: its pages with their columns kept, and the values of its form. */
import type { ReadFileOptions, ReadFileResult } from './read-file';
import { alignedText, type PageText } from './aligned-text';
import { plainText } from './decode-text';
import { startOcr } from './ocr';

const MAX_PAGES = 300;
const MAX_OCR_PAGES = 50;
/** About 150 dots per inch on A4. More was not better in our test, only slower. */
const OCR_PAGE_WIDTH = 1240;
/** A page with fewer characters than this is looked at by OCR. It can be a scan, or a page with little on it. */
const MIN_PAGE_CHARS = 20;

type Matrix = number[];
type TextItem = { str: string; transform: Matrix; width: number; height: number };

function multiply(a: Matrix, b: Matrix): Matrix {
  const [a0 = 1, a1 = 0, a2 = 0, a3 = 1, a4 = 0, a5 = 0] = a;
  const [b0 = 1, b1 = 0, b2 = 0, b3 = 1, b4 = 0, b5 = 0] = b;
  return [
    a0 * b0 + a2 * b1,
    a1 * b0 + a3 * b1,
    a0 * b2 + a2 * b3,
    a1 * b2 + a3 * b3,
    a0 * b4 + a2 * b5 + a4,
    a1 * b4 + a3 * b5 + a5,
  ];
}

/** Where the text is on the page as a person sees it: `view` also turns a rotated page upright. */
export function placeText(item: TextItem, view: Matrix): PageText {
  const [, , c = 0, d = 0, x = 0, baseline = 0] = multiply(view, item.transform);
  const height = Math.hypot(c, d);
  return { text: item.str, x, y: baseline - height, width: item.width, height };
}

/** How many signs of a page's own text a person can read. A font without a character map gives none. */
export function readableChars(text: string): number {
  const chars = text.replace(/\s/g, '');
  const unknown = chars.match(/[\ufffd\ue000-\uf8ff]/g)?.length ?? 0;
  return unknown / (chars.length || 1) < 0.2 ? chars.length : 0;
}

type Pdf = Awaited<ReturnType<(typeof import('unpdf'))['getDocumentProxy']>>;

async function pictureOf(pdf: Pdf, number: number): Promise<ImageBitmap> {
  const page = await pdf.getPage(number);
  const { width } = page.getViewport({ scale: 1 });
  const viewport = page.getViewport({ scale: OCR_PAGE_WIDTH / width });
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);
  await page.render({ canvas, viewport }).promise;
  page.cleanup();
  return createImageBitmap(canvas);
}

/** Puts OCR text in place of the pages without readable text. Returns the pages it could read. */
async function readScans(
  pdf: Pdf,
  pages: string[],
  scans: number[],
  { signal, onProgress }: ReadFileOptions,
): Promise<number[]> {
  const ocr = startOcr(signal);
  const read: number[] = [];
  try {
    for (const [index, number] of scans.entries()) {
      signal.throwIfAborted();
      onProgress(`Reading scan ${index + 1} of ${scans.length}`);
      const text = plainText(alignedText(await ocr.read(await pictureOf(pdf, number))));
      const own = readableChars(pages[number - 1] ?? '');
      // A cover page with two words is no scan: OCR sees the same words.
      if (readableChars(text) <= (own > 0 ? own + MIN_PAGE_CHARS : 0)) continue;
      pages[number - 1] = text;
      read.push(number);
    }
  } finally {
    ocr.stop();
  }
  return read;
}

export async function readPdf(
  bytes: Uint8Array,
  options: ReadFileOptions,
): Promise<ReadFileResult> {
  const { signal, onProgress } = options;
  const { extractFormFields, getDocumentProxy } = await import('unpdf');
  let pdf: Pdf;
  try {
    pdf = await getDocumentProxy(bytes, { verbosity: 0 });
  } catch (error) {
    if (error instanceof Error && error.name === 'PasswordException')
      return { ok: false, reason: 'It has a password. Save a copy without one and attach that.' };
    throw error;
  }
  try {
    const count = pdf.numPages;
    if (count > MAX_PAGES)
      return { ok: false, reason: `It has ${count} pages; the limit is ${MAX_PAGES}. Attach the part you need.` };
    const pages: string[] = [];
    const scans: number[] = [];
    for (let number = 1; number <= count; number++) {
      signal.throwIfAborted();
      onProgress(`Reading page ${number} of ${count}`);
      const page = await pdf.getPage(number);
      const view = page.getViewport({ scale: 1 }).transform as Matrix;
      const { items } = await page.getTextContent();
      const placed = items.flatMap((item) =>
        'str' in item ? [placeText(item as TextItem, view)] : [],
      );
      const text = plainText(alignedText(placed));
      if (readableChars(text) < MIN_PAGE_CHARS) scans.push(number);
      pages.push(text);
      page.cleanup();
    }
    const form = (await extractFormFields(pdf)).filter(
      (field) => field.value && field.value !== 'Off',
    );
    if (scans.length > MAX_OCR_PAGES)
      return { ok: false, reason: `${scans.length} of its pages are scans; the limit is ${MAX_OCR_PAGES}. Attach the part you need.` };
    const ocrPages =
      scans.length > 0 ? await readScans(pdf, pages, scans, options) : [];
    if (scans.length === count && ocrPages.length === 0 && form.length === 0)
      return { ok: false, reason: 'It is a scan, and no text could be read from it.' };
    const parts = pages.map((text, index) => `--- page ${index + 1} ---\n${text}`);
    if (form.length > 0)
      parts.push(
        `--- form values ---\n${form.map((field) => `${field.name}: ${field.value}`).join('\n')}`,
      );
    return {
      ok: true,
      source: { kind: 'pdf', pages: count, ocrPages },
      text: `${parts.join('\n\n')}\n`,
    };
  } finally {
    await pdf.loadingTask.destroy();
  }
}
