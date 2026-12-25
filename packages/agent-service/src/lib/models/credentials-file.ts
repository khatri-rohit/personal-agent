/** The saved provider keys, `credentials.json` in the agent home. Changing one provider's key never touches another's. */

import { readFileSync, statSync } from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';

import { writeJsonAtomic } from '../platform/atomic-write';

export const CREDENTIALS_FILE = 'credentials.json';

type Account = 'ollama' | 'opencode';

type Entries = Record<string, unknown>;

function parseEntries(raw: string): Entries {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Entries;
  } catch {}
  return {};
}

/** Re-read when it changes: `auth login` in a terminal applies to a running server. */
export class CredentialsFile {
  private readonly file: string;
  private cached: { mtimeMs: number; entries: Entries } | null = null;

  constructor(private readonly home: string) {
    this.file = path.join(home, CREDENTIALS_FILE);
  }

  /** The key saved for this address: one saved for another address is not sent there. */
  key(account: Account, url: string): string | undefined {
    const entry = this.entries()[account] as { url?: unknown; key?: unknown } | null | undefined;
    return entry?.url === url && typeof entry.key === 'string' ? entry.key : undefined;
  }

  async save(account: Account, entry: { url: string; key: string }): Promise<void> {
    await mkdir(this.home, { recursive: true });
    await this.write({ ...this.saved(), [account]: entry });
  }

  async remove(account: Account): Promise<void> {
    const { [account]: _removed, ...rest } = this.saved();
    if (Object.keys(rest).length > 0) return this.write(rest);
    await rm(this.file, { force: true });
    this.cached = null;
  }

  private async write(entries: Entries): Promise<void> {
    await writeJsonAtomic(this.file, entries, 0o600);
    this.cached = null;
  }

  /** What a write starts from, read now. A file that is there but cannot be read is an error: writing over it would lose the other keys. */
  private saved(): Entries {
    try {
      return parseEntries(readFileSync(this.file, 'utf8'));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return {};
      throw error;
    }
  }

  private entries(): Entries {
    try {
      const { mtimeMs } = statSync(this.file);
      if (this.cached?.mtimeMs !== mtimeMs)
        this.cached = { mtimeMs, entries: parseEntries(readFileSync(this.file, 'utf8')) };
    } catch {
      this.cached = null;
    }
    return this.cached?.entries ?? {};
  }
}
