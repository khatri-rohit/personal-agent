/**
 * The API for development: bundles the workspace's TypeScript source (no
 * package builds needed), serves on :3333 for the Vite page on :4200, and
 * restarts when a source file changes.
 */
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

import { context } from 'esbuild';

import {
  bundleOptions,
  copySkills,
  dist,
  repoRoot,
  writeStamp,
} from './bundle.mjs';

const ARGS = [
  ...['--dev-env', '.env', 'serve'],
  ...['--port', '3333', '--ui-url', 'http://localhost:4200'],
];

/** @type {import('node:child_process').ChildProcess | null} */
let server = null;

/** Stop the running server and wait until it is gone: one server per home. */
async function stop() {
  const running = server;
  server = null;
  if (!running || running.exitCode !== null) return;
  await new Promise((resolve) => {
    running.once('exit', resolve);
    running.kill();
  });
}

async function restart() {
  await stop();
  server = spawn(process.execPath, [path.join(dist, 'main.js'), ...ARGS], {
    cwd: repoRoot,
    stdio: 'inherit',
  });
}

mkdirSync(dist, { recursive: true });
copySkills();
writeStamp();
const bundler = await context({
  ...bundleOptions,
  conditions: ['@agent/source'],
  sourcemap: true,
  plugins: [
    {
      name: 'restart',
      setup(build) {
        build.onEnd((result) =>
          result.errors.length === 0 ? restart() : undefined,
        );
      },
    },
  ],
});
await bundler.watch();

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, async () => {
    await stop();
    await bundler.dispose();
    process.exit(0);
  });
}
