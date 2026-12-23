/** Bundles `src/cli/main.ts` and runs it with the remaining arguments. */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { build } from 'esbuild';

const packageRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
// The repo's own .env names the agent home, as it does for `npm run agent`. A set variable wins.
const envFile = path.resolve(packageRoot, '../../.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);

const outfile = path.join(packageRoot, 'dist-cli', 'cli.cjs');

await build({
  entryPoints: [path.join(packageRoot, 'src', 'cli', 'main.ts')],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node22',
  outfile,
  logLevel: 'warning',
});

const result = spawnSync(
  process.execPath,
  [outfile, ...process.argv.slice(2)],
  {
    stdio: 'inherit',
    env: process.env,
  },
);
process.exit(result.status ?? 1);
