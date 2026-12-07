/**
 * Writes `dist/build.json`: the product version and the code this build was
 * made from. Never cached, so the stamp always names the checkout it ran in.
 * The dirty hash must stay the eval runner's (`agent-eval/src/runner/runner.ts`
 * `harnessVersion`): an eval compares the two to catch a stale server.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const appRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const repoRoot = path.resolve(appRoot, '../..');

function git(args) {
  const result = spawnSync('git', args, { cwd: repoRoot, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, windowsHide: true });
  return result.status === 0 ? result.stdout : null;
}

const { version } = JSON.parse(readFileSync(path.join(appRoot, 'package.json'), 'utf8'));
const head = git(['rev-parse', 'HEAD']);
// Same pathspec as the eval runner: the task corpus (evals/) is not harness code.
const diff = head ? (git(['diff', 'HEAD', '--', '.', ':(exclude)evals']) ?? '') : '';
const stamp = {
  version,
  sha: head ? head.trim() : null,
  dirty: diff.trim() ? createHash('sha256').update(diff).digest('hex').slice(0, 16) : null,
};
writeFileSync(path.join(appRoot, 'dist', 'build.json'), `${JSON.stringify(stamp, null, 2)}\n`);
console.log(`stamp: ${stamp.version} ${stamp.sha ? stamp.sha.slice(0, 8) : 'no git'}${stamp.dirty ? `+${stamp.dirty}` : ''}`);
