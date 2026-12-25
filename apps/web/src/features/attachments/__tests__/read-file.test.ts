/** Text files of every encoding, and the reasons a file is refused. */
import { describe, expect, it } from 'vitest';

import { readFile } from '../read-file';

const read = (name: string, ...parts: BlobPart[]) =>
  readFile(new File(parts, name), {
    signal: new AbortController().signal,
    onProgress: () => undefined,
  });
const bytes = (...values: number[]) => new Uint8Array(values);

describe('reading an attached text file', () => {
  it('reads UTF-8 and gives Unix line ends, without the byte order mark', async () => {
    expect(
      await read('a.md', bytes(0xef, 0xbb, 0xbf), 'Größe\r\nnext\rlast'),
    ).toEqual({
      ok: true,
      source: { kind: 'text' },
      text: 'Größe\nnext\nlast',
    });
  });

  it('reads what Excel and Notepad write on Windows', async () => {
    expect(
      await read('ansi.csv', 'Caf', bytes(0xe9), ';5 ', bytes(0x80)),
    ).toMatchObject({ text: 'Café;5 €' });
    const utf16 = bytes(0xff, 0xfe, 0x47, 0, 0xf6, 0);
    expect(await read('unicode.txt', utf16)).toMatchObject({ text: 'Gö' });
  });

  it('says why a file cannot be read, from its content and not its name', async () => {
    const reason = async (name: string, ...parts: BlobPart[]) => {
      const result = await read(name, ...parts);
      return result.ok ? 'read' : result.reason;
    };
    expect(await reason('empty.txt', ' \n')).toMatch(/no text/);
    expect(await reason('a.txt', bytes(1, 0, 2))).toMatch(/not a text file/);
    expect(
      await reason('a.txt', 'PK\x03\x04', bytes(0), 'xl/workbook.xml'),
    ).toMatch(/Excel/);
    expect(await reason('a.docx', bytes(0xd0, 0xcf, 0x11, 0xe0, 0))).toMatch(
      /old Office/,
    );
    expect(await reason('big.log', 'x'.repeat(1_000_001))).toMatch(
      /more than 1 MB of text/,
    );
    expect(await reason('fits.log', 'x'.repeat(900_000))).toBe('read');
  });
});
