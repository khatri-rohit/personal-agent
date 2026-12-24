/** A PDF as text: its pages with their columns kept, and the values of its form. */
import { extractFormFields, getDocumentProxy } from 'unpdf';

import type { ReadFileOptions, ReadFileResult } from './read-file';
import { alignedText, type PageText } from './aligned-text';
import { plainText } from './decode-text';
import { startOcr, type Ocr } from './ocr';

const MAX_PAGES = 300;
const MAX_OCR_PAGES = 50;
/** About 150 dots per inch on A4. More was not better in our test, only slower. */
const OCR_PAGE_WIDTH = 1240;
/** A little more than A4 at that width. Browsers cannot draw a long page in one picture. */
const OCR_SLICE_HEIGHT = 2000;
const OCR_SLICE_MARGIN = 60;
const OCR_PAGE_MAX_HEIGHT = 30 * OCR_SLICE_HEIGHT;
const NO_TEXT = '(no text could be read on this page)';
/** A page with fewer characters than this is looked at by OCR. It can be a scan, or a page with little on it. */
const MIN_PAGE_CHARS = 20;

type Matrix = number[];
type TextItem = {
  str: string;
  transform: Matrix;
  width: number;
  height: number;
};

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
  const [, , c = 0, d = 0, x = 0, baseline = 0] = multiply(
    view,
    item.transform,
  );
  const height = Math.hypot(c, d);
  return { text: item.str, x, y: baseline - height, width: item.width, height };
}

/** How many signs of a page's own text a person can read. A font without a character map gives none. */
export function readableChars(text: string): number {
  const chars = text.replace(/\s/g, '');
  const unknown = chars.match(/[\ufffd\ue000-\uf8ff]/g)?.length ?? 0;
  return unknown / (chars.length || 1) < 0.2 ? chars.length : 0;
}

type Pdf = Awaited<ReturnType<typeof getDocumentProxy>>;

/** Where each slice of a page starts. An A4 page is one slice; a long receipt is many. */
export function sliceStarts(height: number): number[] {
  const count = Math.max(1, Math.ceil(height / OCR_SLICE_HEIGHT));
  return Array.from({ length: count }, (_, index) => index * OCR_SLICE_HEIGHT);
}

/**
 * The texts on a scanned page, read slice by slice at full size. Slices
 * overlap by a margin, so a line on the border is whole in one of them, and
 * each line counts only in the slice that holds its middle.
 */
async function ocrPage(
  pdf: Pdf,
  number: number,
  ocr: Ocr,
): Promise<PageText[]> {
  const page = await pdf.getPage(number);
  const { width, height } = page.getViewport({ scale: 1 });
  const scale = Math.min(OCR_PAGE_WIDTH / width, OCR_PAGE_MAX_HEIGHT / height);
  const starts = sliceStarts(height * scale);
  const found: PageText[] = [];
  for (const start of starts) {
    const top = Math.max(0, start - OCR_SLICE_MARGIN);
    const end = start === starts.at(-1) ? Infinity : start + OCR_SLICE_HEIGHT;
    const bottom = Math.min(height * scale, end + OCR_SLICE_MARGIN);
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(width * scale);
    canvas.height = Math.ceil(bottom - top);
    const viewport = page.getViewport({ scale, offsetY: -top });
    await page.render({ canvas, viewport }).promise;
    const texts = await ocr.read(await createImageBitmap(canvas));
    for (const text of texts) {
      const placed = { ...text, y: text.y + top };
      const middle = placed.y + placed.height / 2;
      if (middle >= (start === 0 ? -Infinity : start) && middle < end)
        found.push(placed);
    }
  }
  page.cleanup();
  return found;
}

/**
 * Puts OCR text in place of the pages without readable text. Returns the pages
 * it read. A cover page with two words is no scan: OCR has to see more than
 * the page's own text to count.
 */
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
      const text = plainText(alignedText(await ocrPage(pdf, number, ocr)));
      const own = readableChars(pages[number - 1] ?? '');
      if (readableChars(text) <= (own > 0 ? own + MIN_PAGE_CHARS : 0)) continue;
      pages[number - 1] = text;
      read.push(number);
    }
  } finally {
    ocr.stop();
  }
  return read;
}

/** The text of every page, and the numbers of the pages that OCR has to look at. */
async function readPages(
  pdf: Pdf,
  { signal, onProgress }: ReadFileOptions,
): Promise<{ pages: string[]; scans: number[] }> {
  const pages: string[] = [];
  const scans: number[] = [];
  for (let number = 1; number <= pdf.numPages; number++) {
    signal.throwIfAborted();
    onProgress(`Reading page ${number} of ${pdf.numPages}`);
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
  return { pages, scans };
}

/** The filled fields of the PDF's form. They are not part of the text of its pages. */
async function readForm(pdf: Pdf): Promise<string[]> {
  const fields = await extractFormFields(pdf);
  return fields
    .filter(({ value }) => value && value !== 'Off')
    .map(({ name, value }) => `${name}: ${value}`);
}

async function openPdf(bytes: Uint8Array): Promise<Pdf | null> {
  try {
    return await getDocumentProxy(bytes, { verbosity: 0 });
  } catch (error) {
    if (error instanceof Error && error.name === 'PasswordException')
      return null;
    throw error;
  }
}

/** The whole PDF as text. A page nobody could read says so: the agent must not take it for an empty one. */
export async function readPdf(
  bytes: Uint8Array,
  options: ReadFileOptions,
): Promise<ReadFileResult> {
  const refuse = (reason: string) => ({ ok: false as const, reason });
  const pdf = await openPdf(bytes);
  if (!pdf)
    return refuse(
      'It has a password. Save a copy without one and attach that.',
    );
  try {
    if (pdf.numPages > MAX_PAGES)
      return refuse(
        `It has ${pdf.numPages} pages; the limit is ${MAX_PAGES}. Attach the part you need.`,
      );
    const { pages, scans } = await readPages(pdf, options);
    const form = await readForm(pdf);
    if (scans.length > MAX_OCR_PAGES)
      return refuse(
        `${scans.length} of its pages are scans; the limit is ${MAX_OCR_PAGES}. Attach the part you need.`,
      );
    const ocrPages =
      scans.length > 0 ? await readScans(pdf, pages, scans, options) : [];
    if (form.length === 0 && pages.every((text) => readableChars(text) === 0))
      return refuse('It is a scan, and no text could be read from it.');
    const parts = pages.map(
      (text, index) =>
        `--- page ${index + 1} ---\n${readableChars(text) > 0 ? text : NO_TEXT}`,
    );
    if (form.length > 0) parts.push(`--- form values ---\n${form.join('\n')}`);
    return {
      ok: true,
      source: { kind: 'pdf', pages: pdf.numPages, ocrPages },
      text: `${parts.join('\n\n')}\n`,
    };
  } finally {
    await pdf.loadingTask.destroy();
  }
}
