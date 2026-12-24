/**
 * The text of a text file, or null for a binary one. Windows programs still
 * write UTF-16 and Windows-1252 (a CSV file from Excel), so UTF-8 is only the
 * first guess.
 */
export function decodeText(bytes: Uint8Array): string | null {
  const encoding = byteOrderMark(bytes);
  if (!encoding && bytes.includes(0)) return null;
  return plainText(decodeAs(encoding, bytes));
}

function byteOrderMark(bytes: Uint8Array): string | null {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return 'utf-16le';
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return 'utf-16be';
  return null;
}

function decodeAs(encoding: string | null, bytes: Uint8Array): string {
  if (encoding) return new TextDecoder(encoding).decode(bytes);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

/** Unix line ends and no characters that a prompt or a JSON file cannot carry well. */
export function plainText(text: string): string {
  return (
    text
      .replace(/\r\n?/g, '\n')
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u0008\u000b\u000e-\u001f]/g, '')
      .replace(/\f/g, '\n')
  );
}
