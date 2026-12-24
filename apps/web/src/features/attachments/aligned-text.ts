/** Turns placed pieces of text into lines of plain text whose columns still line up. */

/** A piece of text on a page, in page units; `y` grows downwards. PDF text and OCR both give this. */
export type PageText = {
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
};

type Row = { middle: number; height: number; items: PageText[] };

const isSame = (a: PageText, b: PageText) =>
  a.text === b.text && Math.abs(a.x - b.x) < 1 && Math.abs(a.y - b.y) < 1;

/** Items on one line of the page, top to bottom. Text written twice in one place (how some programs print bold) counts once. */
function rowsOf(items: PageText[]): Row[] {
  const rows: Row[] = [];
  const middle = (item: PageText) => item.y + item.height / 2;
  for (const item of [...items].sort((a, b) => middle(a) - middle(b))) {
    const row = rows.at(-1);
    if (
      !row ||
      Math.abs(middle(item) - row.middle) >=
        Math.min(item.height, row.height) / 2
    ) {
      rows.push({ middle: middle(item), height: item.height, items: [item] });
      continue;
    }
    if (row.items.some((other) => isSame(other, item))) continue;
    row.items.push(item);
    row.middle += (middle(item) - row.middle) / row.items.length;
  }
  return rows;
}

function median(values: number[]): number {
  return values.sort((a, b) => a - b)[values.length >> 1] ?? 1;
}

/**
 * The text of a page with one line per row and its columns kept by spaces, so
 * an empty table cell stays a gap instead of moving the next cell into it.
 */
export function alignedText(items: PageText[]): string {
  const shown = items.filter(
    (item) => item.text.trim() !== '' && item.height > 0 && item.width > 0,
  );
  if (shown.length === 0) return '';
  const charWidth = median(shown.map((item) => item.width / item.text.length));
  const left = Math.min(...shown.map((item) => item.x));
  return rowsOf(shown)
    .map((row) => {
      let line = '';
      let end = left;
      for (const item of row.items.sort((a, b) => a.x - b.x)) {
        const gap = item.x - end;
        const column = Math.round((item.x - left) / charWidth);
        if (gap > charWidth * 2)
          line += ' '.repeat(Math.max(column - line.length, line ? 3 : 0));
        else if (line && gap > charWidth / 4) line += ' ';
        line += item.text;
        end = item.x + item.width;
      }
      return line.trimEnd();
    })
    .join('\n');
}
