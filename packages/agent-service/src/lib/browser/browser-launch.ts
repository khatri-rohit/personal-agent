/**
 * Spawns the Playwright MCP helper for one browser connection.
 */

import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

import type { BrowserFailure } from '@agent/agent-models';

export type HelperLaunch = {
  cli: string;
  args: string[];
  env: Record<string, string>;
  cwd: string;
  connectMs: number;
};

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
