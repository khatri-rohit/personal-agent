import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

import dotenv from 'dotenv';
import { parseBuildStamp, type BuildStamp } from '@agent/agent-models';

/**
 * The three roots of a running harness, resolved here once and passed down:
 *
 * - install: the files that ship (`main.js`, `ui/`, `skills/`, `build.json`),
 *   found from the running file. Read-only.
 * - home: the user's data (agent-service resolves it from the config).
 * - project: the folder the command was run from. Untrusted: nothing in it
 *   configures the harness, so no `.env` is ever searched for.
 */
export type Install = {
  dir: string;
  uiDir: string;
  /** The built-in skills, or null when this build has none. */
  skillsDir: string | null;
  /** What this build was made from; null for a build without a stamp (the dev watch build). */
  build: BuildStamp | null;
};

/** `dir` is the folder of the running bundle (`__dirname` of main.js). */
export function resolveInstall(dir: string): Install {
  const skillsDir = path.join(dir, 'skills');
  let build: BuildStamp | null = null;
  try {
    build = parseBuildStamp(JSON.parse(readFileSync(path.join(dir, 'build.json'), 'utf8')));
  } catch {
    // No stamp.
  }
  return { dir, uiDir: path.join(dir, 'ui'), skillsDir: existsSync(skillsDir) ? skillsDir : null, build };
}

/** Env variables that hold a path, and so may be relative to the file that sets them. */
const PATH_VARIABLES = ['AGENT_HOME'] as const;

/**
 * `--dev-env <file>`, a global option before the command: development opts in
 * to an env file; an installed harness never reads one. Returns the arguments
 * without it, so no command (or `run`'s free-text query) sees it.
 */
export function takeDevEnv(argv: readonly string[]): { file: string | null; rest: string[] } {
  const [first, second] = argv;
  if (first === '--dev-env') {
    if (second === undefined) throw new Error('--dev-env needs a file');
    return { file: second, rest: argv.slice(2) };
  }
  if (first?.startsWith('--dev-env=')) return { file: first.slice('--dev-env='.length), rest: argv.slice(1) };
  return { file: null, rest: [...argv] };
}

/**
 * The variables `file` and its sibling `.env.local` add to `env`: `.env.local`
 * before the file, neither over a variable already set. A relative path
 * variable resolves from the file's folder, wherever the command runs. That
 * includes one already in `env`: Nx loads the root `.env` into its tasks, so
 * the file's own value can arrive that way.
 */
export function devEnvVariables(file: string, env: Record<string, string | undefined>): Record<string, string> {
  const dir = path.dirname(file);
  const added: Record<string, string> = {};
  for (const candidate of [path.join(dir, '.env.local'), file]) {
    if (!existsSync(candidate)) continue;
    for (const [key, value] of Object.entries(dotenv.parse(readFileSync(candidate)))) {
      if (env[key] === undefined && added[key] === undefined) added[key] = value;
    }
  }
  for (const key of PATH_VARIABLES) {
    const value = added[key] ?? env[key];
    if (value) added[key] = path.resolve(dir, value);
  }
  return added;
}
