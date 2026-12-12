import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

import type { BrowserFailure } from '@agent/agent-models';

/** How to start the Playwright helper for one connection. */
export type HelperLaunch = {
  /** Path of the helper's `cli.js`. */
  cli: string;
  args: string[];
  /** Added to the child's stripped environment. Never logged. */
  env: Record<string, string>;
  cwd: string;
  /** How long Chrome may take to answer the first call. */
  connectMs: number;
};

/** The launch, or why there is none. */
export type LaunchAnswer = HelperLaunch | { failure: BrowserFailure; text: string };

/** The helper installed next to the running file: the repo's own, in development. Never the current folder: that can be the user's project. */
export function bundledHelperCli(): string | null {
  const entry = process.argv[1];
  if (!entry) return null;
  try {
    const manifest = createRequire(entry).resolve('@playwright/mcp/package.json');
    return join(dirname(manifest), 'cli.js');
  } catch {
    return null;
  }
}
