import { readFileSync } from 'node:fs';

/** Split one CSV line; a quoted value may hold commas and doubled quotes. */
function cells(line) {
  const values = [];
  let value = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const char = line[i];
    if (quoted && char === '"' && line[i + 1] === '"') {
      value += '"';
      i++;
    } else if (char === '"') quoted = !quoted;
    else if (char === ',' && !quoted) {
      values.push(value);
      value = '';
    } else value += char;
  }
  return [...values, value];
}

try {
  const [keys, ...rows] = readFileSync(process.argv[2], 'utf8')
    .split(/\r?\n/)
    .filter(Boolean)
    .map(cells);
  const objects = rows.map((row) =>
    Object.fromEntries(keys.map((key, i) => [key, row[i] ?? ''])),
  );
  console.log(JSON.stringify(objects, null, 2));
} catch (error) {
  console.error(`Cannot read ${process.argv[2]}: ${error.code ?? error.message}`);
  process.exit(1);
}
