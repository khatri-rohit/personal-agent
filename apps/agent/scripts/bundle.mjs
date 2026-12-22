/** The one-file server bundle, and what sits next to it: the built-in skills and the build stamp. */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

export const appRoot = path.dirname(import.meta.dirname);
export const repoRoot = path.resolve(appRoot, '../..');
export const dist = path.join(appRoot, 'dist');

const NODE_CHECK =
  "if(parseInt(process.versions.node,10)<24){console.error('This needs Node.js 24 or newer (found '+process.versions.node+'). Install it from https://nodejs.org');process.exit(1)}";

/** @type {import('esbuild').BuildOptions} */
export const bundleOptions = {
  absWorkingDir: repoRoot,
  entryPoints: { main: 'apps/agent/src/main.ts' },
  outdir: 'apps/agent/dist',
  tsconfig: 'apps/agent/tsconfig.app.json',
  platform: 'node',
  format: 'cjs',
  target: 'esnext',
  bundle: true,
  metafile: true,
  banner: { js: `#!/usr/bin/env node\n${NODE_CHECK}` },
  logLevel: 'info',
};

/** The built-in skills the server reads from its own folder. */
export function copySkills() {
  const to = path.join(dist, 'skills');
  rmSync(to, { recursive: true, force: true });
  cpSync(path.join(repoRoot, 'packages/agent-core/skills'), to, {
    recursive: true,
  });
}

/**
 * Write `build.json`: the product version and the code this build was made
 * from. The dirty hash must stay the eval runner's
 * (`agent-eval/src/runner/runner.ts` `harnessVersion`): an eval compares the
 * two to catch a stale server.
 */
export function writeStamp() {
  const { version } = JSON.parse(
    readFileSync(path.join(appRoot, 'package.json'), 'utf8'),
  );
  const head = git(['rev-parse', 'HEAD']);
  // Same pathspec as the eval runner: the task corpus (evals/) is not harness code.
  const diff = head
    ? (git(['diff', 'HEAD', '--', '.', ':(exclude)evals']) ?? '')
    : '';
  const stamp = {
    version,
    sha: head ? head.trim() : null,
    dirty: diff.trim()
      ? createHash('sha256').update(diff).digest('hex').slice(0, 16)
      : null,
  };
  writeFileSync(
    path.join(dist, 'build.json'),
    `${JSON.stringify(stamp, null, 2)}\n`,
  );
  console.log(
    `stamp: ${stamp.version} ${stamp.sha ? stamp.sha.slice(0, 8) : 'no git'}${stamp.dirty ? `+${stamp.dirty}` : ''}`,
  );
}

function git(args) {
  const result = spawnSync('git', args, {
    cwd: repoRoot,
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
    windowsHide: true,
  });
  return result.status === 0 ? result.stdout : null;
}
