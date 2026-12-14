/**
 * Install, home, and project roots for the CLI. Only `--dev-env` may load
 * repo env; the project cwd never configures the harness.
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

import dotenv from 'dotenv';
import { parseBuildStamp, type BuildStamp } from '@agent/agent-models';

export type Install = {
  dir: string;
  uiDir: string;
  skillsDir: string | null;
  build: BuildStamp | null;
};

/** `dir` is the folder of the running bundle (`__dirname` of main.js). */
export function resolveInstall(dir: string): Install {
  const skillsDir = path.join(dir, 'skills');
  let build: BuildStamp | null = null;
  try {
    build = parseBuildStamp(
      JSON.parse(readFileSync(path.join(dir, 'build.json'), 'utf8')),
    );
  } catch {
    /* empty */
  }
  return {
    dir,
    uiDir: path.join(dir, 'ui'),
    skillsDir: existsSync(skillsDir) ? skillsDir : null,
    build,
  };
}

const PATH_VARIABLES = ['AGENT_HOME'] as const;

/**
 * `--dev-env <file>`, a global option before the command: development opts in
 * to an env file; an installed harness never reads one. Returns the arguments
 * without it, so no command (or `run`'s free-text query) sees it.
 */
export function takeDevEnv(argv: readonly string[]): {
  file: string | null;
  rest: string[];
} {
  const [first, second] = argv;
  if (first === '--dev-env') {
    if (second === undefined) throw new Error('--dev-env needs a file');
    return { file: second, rest: argv.slice(2) };
  }
  if (first?.startsWith('--dev-env='))
    return { file: first.slice('--dev-env='.length), rest: argv.slice(1) };
  return { file: null, rest: [...argv] };
}

/**
 * The variables `file` and its sibling `.env.local` add to `env`: `.env.local`
 * before the file, neither over a variable already set. A relative path
 * variable resolves from the file's folder, wherever the command runs. That
 * includes one already in `env`: Nx loads the root `.env` into its tasks, so
 * the file's own value can arrive that way.
 */
export function devEnvVariables(
  file: string,
  env: Record<string, string | undefined>,
): Record<string, string> {
  const dir = path.dirname(file);
  const added: Record<string, string> = {};
  for (const candidate of [path.join(dir, '.env.local'), file]) {
    if (!existsSync(candidate)) continue;
    for (const [key, value] of Object.entries(
      dotenv.parse(readFileSync(candidate)),
    )) {
      if (env[key] === undefined && added[key] === undefined)
        added[key] = value;
    }
  }
  for (const key of PATH_VARIABLES) {
    const value = added[key] ?? env[key];
    if (value) added[key] = path.resolve(dir, value);
  }
  return added;
}
