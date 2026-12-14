/** Build stamp next to the bundle (`build.json`). */

import type { HarnessVersion } from './flags.js';

export type BuildStamp = {
  version: string;
  harness: HarnessVersion | null;
};

export function parseBuildStamp(raw: unknown): BuildStamp | null {
  if (!raw || typeof raw !== 'object') return null;
  const { version, sha, dirty } = raw as Record<string, unknown>;
  if (typeof version !== 'string') return null;
  const harness =
    typeof sha === 'string' && (dirty === null || typeof dirty === 'string') ? { sha, dirty } : null;
  return { version, harness };
}