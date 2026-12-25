/** A Word file (.docx) as Markdown. */
import mammoth from 'mammoth';
import Turndown from 'turndown';

import type { ReadFileResult } from './read-file';
import { plainText } from './decode-text';

type Row = { cells: string[] };

const span = (cell: Element, name: string) =>
  Math.max(1, Number(cell.getAttribute(name)) || 1);

function cellText(cell: Element): string {
  const paragraphs = Array.from(cell.getElementsByTagName('p'));
  const text = paragraphs.length
    ? paragraphs.map((p) => p.textContent).join(' ')
    : cell.textContent;
  return (text ?? '').replace(/\s+/g, ' ').trim().replaceAll('|', '\\|');
}

/**
 * The table's own rows (a table inside a cell has rows too). Every row gets a cell for every column, so columns do not move around merged
 * cells. A cell merged over rows holds for each of them, so its text is repeated.
 */
function gridOf(table: Element): Row[] {
  const grid: string[][] = [];
  const isOwn = (row: Element) =>
    row.parentNode === table || row.parentNode?.parentNode === table;
  const rows = Array.from(table.getElementsByTagName('tr')).filter(isOwn);
  rows.forEach((row, at) => {
    const line = (grid[at] ??= []);
    let column = 0;
    for (const cell of Array.from(row.children)) {
      while (line[column] !== undefined) column += 1;
      const text = cellText(cell);
      for (
        let down = 0;
        down < span(cell, 'rowspan') && at + down < rows.length;
        down++
      )
        for (let right = 0; right < span(cell, 'colspan'); right++)
          (grid[at + down] ??= [])[column + right] = right === 0 ? text : '';
    }
  });
  const width = Math.max(0, ...grid.map((line) => line.length));
  return grid.map((line) => ({
    cells: Array.from({ length: width }, (_, column) => line[column] ?? ''),
  }));
}

function tableMarkdown(table: Element): string {
  const line = ({ cells }: Row) => `| ${cells.join(' | ')} |`;
  const [head, ...body] = gridOf(table);
  if (!head || head.cells.length === 0) return '';
  const rule = { cells: head.cells.map(() => '---') };
  return `\n\n${[head, rule, ...body].map(line).join('\n')}\n\n`;
}

/**
 * Word to HTML to Markdown, without pictures. Signs are not escaped, because
 * the agent quotes this text. `mammoth` takes the file as `arrayBuffer` in the
 * browser and as `buffer` in Node, where the tests run.
 */
export async function readWord(bytes: Uint8Array): Promise<ReadFileResult> {
  const file = bytes.slice().buffer;
  const { value } = await mammoth.convertToHtml(
    { arrayBuffer: file, buffer: file } as unknown as {
      arrayBuffer: ArrayBuffer;
    },
    { convertImage: mammoth.images.imgElement(async () => ({ src: '' })) },
  );
  const markdown = new Turndown({ headingStyle: 'atx', bulletListMarker: '-' });
  markdown.escape = (text) => text;
  markdown.addRule('table', {
    filter: 'table',
    replacement: (_content, node) => tableMarkdown(node as Element),
  });
  markdown.remove(['img' as never]);
  return {
    ok: true,
    source: { kind: 'word' },
    text: plainText(`${markdown.turndown(value)}\n`),
  };
}
