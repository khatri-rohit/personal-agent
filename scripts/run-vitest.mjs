/**
 * Runs vitest in the package this is called from, with the drive letter in
 * upper case. A Windows shell can start in `d:\\…`; vitest then loads
 * @vitest/runner twice (d: and D:) and finds no runner when it collects.
 */
import { spawnSync } from 'node:child_process';
import path from 'node:path';

const cwd = process.cwd().replace(/^[a-z]:/, (drive) => drive.toUpperCase());
process.chdir(cwd);

const vitest = path.join(cwd, '../../node_modules/vitest/vitest.mjs');
const { status } = spawnSync(
  process.execPath,
  [vitest, ...process.argv.slice(2)],
  { stdio: 'inherit', cwd },
);
process.exit(status ?? 1);
