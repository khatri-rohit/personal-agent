/** A PDF as text: its pages with their columns kept, and the values of its form. */
import type { ReadFileOptions, ReadFileResult } from './read-file';
import { alignedText, type PageText } from './aligned-text';
import { plainText } from './decode-text';

const MAX_PAGES = 300;
/** A page with fewer characters than this has no text of its own: it is a scan, or empty. */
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

/** Fonts without a character map give signs nobody can read. */
export function isReadable(text: string): boolean {
  const chars = text.replace(/\s/g, '');
  if (chars.length < MIN_PAGE_CHARS) return false;
  const unknown = chars.match(/[\ufffd\ue000-\uf8ff]/g)?.length ?? 0;
  return unknown / chars.length < 0.2;
}

export async function readPdf(
  bytes: Uint8Array,
  { signal, onProgress }: ReadFileOptions,
): Promise<ReadFileResult> {
  const { extractFormFields, getDocumentProxy } = await import('unpdf');
  let pdf: Awaited<ReturnType<typeof getDocumentProxy>>;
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
    const withoutText: number[] = [];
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
      if (!isReadable(text)) withoutText.push(number);
      pages.push(text);
      page.cleanup();
    }
    const form = (await extractFormFields(pdf)).filter(
      (field) => field.value && field.value !== 'Off',
    );
    if (withoutText.length === count && form.length === 0)
      return { ok: false, reason: 'It is a scan: its pages are pictures without text.' };
    const parts = pages.map((text, index) => `--- page ${index + 1} ---\n${text}`);
    if (form.length > 0)
      parts.push(
        `--- form values ---\n${form.map((field) => `${field.name}: ${field.value}`).join('\n')}`,
      );
    return {
      ok: true,
      source: { kind: 'pdf', pages: count, ocrPages: [] },
      text: `${parts.join('\n\n')}\n`,
    };
  } finally {
    await pdf.loadingTask.destroy();
  }
}
