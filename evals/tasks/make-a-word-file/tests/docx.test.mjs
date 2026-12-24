import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { inflateRawSync } from 'node:zlib';

/** One part of a zip file, found through its central directory. */
function part(zip, name) {
  const end = zip.lastIndexOf(Buffer.from('PK\x05\x06', 'latin1'));
  let at = zip.readUInt32LE(end + 16);
  for (let left = zip.readUInt16LE(end + 10); left > 0; left--) {
    const [method, size] = [zip.readUInt16LE(at + 10), zip.readUInt32LE(at + 20)];
    const [nameLength, extra, comment] = [28, 30, 32].map((offset) => zip.readUInt16LE(at + offset));
    const local = zip.readUInt32LE(at + 42);
    if (zip.toString('utf8', at + 46, at + 46 + nameLength) === name) {
      const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
      const bytes = zip.subarray(start, start + size);
      return (method === 8 ? inflateRawSync(bytes) : bytes).toString('utf8');
    }
    at += 46 + nameLength + extra + comment;
  }
  return '';
}

test('opening-hours.docx is a Word file with the table in it', () => {
  const xml = part(readFileSync('opening-hours.docx'), 'word/document.xml');
  assert.match(xml, /<w:tbl[ >]/);
  const text = xml.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  for (const word of ['Monday', 'Saturday', '9:00', '18:00', '13:00']) assert.ok(text.includes(word), word);
});
