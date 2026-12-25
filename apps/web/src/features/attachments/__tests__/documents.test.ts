/** PDF and Word files as the agent gets them, on real files in `__fixtures__`. */
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { alignedText } from '../aligned-text';
import { readableChars, sliceStarts } from '../pdf';
import { readFile } from '../read-file';

async function read(name: string) {
  const bytes = readFileSync(
    path.join(import.meta.dirname, '../__fixtures__', name),
  );
  const steps: string[] = [];
  const result = await readFile(new File([new Uint8Array(bytes)], name), {
    signal: new AbortController().signal,
    onProgress: (step) => steps.push(step),
  });
  if (!result.ok) throw new Error(result.reason);
  return { ...result, steps, lines: result.text.split('\n') };
}
/** Under which heading a value stands: the heading that starts nearest to it. */
function columnOf(
  lines: string[],
  value: string,
  headings: string[],
): string | undefined {
  const head =
    lines.find((line) => headings.every((name) => line.includes(name))) ?? '';
  const at = lines.find((line) => line.includes(value))?.indexOf(value) ?? -1;
  return [...headings].sort(
    (a, b) => Math.abs(head.indexOf(a) - at) - Math.abs(head.indexOf(b) - at),
  )[0];
}

describe('a PDF', () => {
  it('keeps every row of a table on one line, under a page mark', async () => {
    const { lines, source, steps } = await read('digital.pdf');
    expect(source).toEqual({ kind: 'pdf', pages: 1, ocrPages: [] });
    expect(steps).toEqual(['Reading page 1 of 1']);
    expect(lines[0]).toBe('--- page 1 ---');
    const row = lines.find((line) => line.includes('INV-2044'));
    expect(row?.trim().split(/\s{2,}/)).toEqual([
      'INV-2044',
      'Café filter',
      '24',
      '22.25',
      '534.00',
    ]);
    expect(lines.filter((line) => /INV-20\d\d/.test(line))).toHaveLength(14);
  });

  it('leaves an empty cell as a gap: a total is not read as a price', async () => {
    const { lines } = await read('hard.pdf');
    const headings = ['Code', 'Item', 'Qty', 'Price', 'Total'];
    expect(columnOf(lines, '37.50', headings)).toBe('Total');
    expect(columnOf(lines, '15.75', headings)).toBe('Price');
    expect(columnOf(lines, '1092.50', headings)).toBe('Total');
  });

  it('reads a page that is stored on its side, and the values of a filled form', async () => {
    const { lines, text } = await read('rotated-form.pdf');
    const headings = ['Code', 'Price', 'Total'];
    expect(columnOf(lines, '37.50', headings)).toBe('Total');
    expect(columnOf(lines, '15.75', headings)).toBe('Price');
    expect(text).toContain('--- form values ---\nfull_name: Ada Lovelace');
  });

  it('reads an A4 scan in one piece and a long receipt in slices', () => {
    expect(sliceStarts(1754)).toEqual([0]);
    expect(sliceStarts(5000)).toEqual([0, 2000, 4000]);
  });

  it('knows a page whose font gives unreadable signs', () => {
    expect(readableChars('Two words')).toBe(8);
    expect(readableChars('\ue001\ue002\ue003'.repeat(20))).toBe(0);
  });
});

describe('a Word file', () => {
  it('becomes Markdown with headings, lists and one table', async () => {
    const { text, source } = await read('doc.docx');
    expect(source).toEqual({ kind: 'word' });
    expect(text).toMatch(/^# Quarterly purchasing report\n\n## Delivery terms/);
    expect(text).toContain(
      '| Invoice | Item | Qty | Unit price | Total |\n| --- | --- | --- | --- | --- |\n| INV-2041 | Copper wire | 3 |',
    );
    expect(text.match(/^\| --- .*$/gm)).toHaveLength(1);
    expect(text).toMatch(/-\s+Warranty covers defects/);
  });

  it('keeps columns in place around merged cells, and quotes text as it is', async () => {
    const { text } = await read('merged.docx');
    expect(text).toContain('Prices_2026 are 1. final');
    expect(text).toContain(
      [
        '| Region | Item | Price |',
        '| --- | --- | --- |',
        '| North | Wire \\| thin | 3 |',
        '| North | Bolt |  |',
        '| Sum |  | 3 |',
      ].join('\n'),
    );
  });
});

describe('alignedText', () => {
  it('prints text that is written twice only once', () => {
    const word = { text: 'Bold', x: 10, y: 10, width: 24, height: 10 };
    expect(alignedText([word, { ...word, x: 10.3 }])).toBe('Bold');
  });
});
