import type { HarnessVersion } from './flags.js';

/** What a build was made from: `build.json`, written next to the bundle by the build. */
export type BuildStamp = {
  /** The product version (the app's package.json). */
  version: string;
  /** The commit and uncommitted changes; null when built outside a git checkout. */
  harness: HarnessVersion | null;
};

/** The file's contents, or null when it is not a stamp. */
export function parseBuildStamp(raw: unknown): BuildStamp | null {
  if (!raw || typeof raw !== 'object') return null;
  const { version, sha, dirty } = raw as Record<string, unknown>;
  if (typeof version !== 'string') return null;
  const harness =
    typeof sha === 'string' && (dirty === null || typeof dirty === 'string') ? { sha, dirty } : null;
  return { version, harness };
}
