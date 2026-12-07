import { readFileSync, statSync } from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';

import { DEFAULT_CLOUD_BASE_URL, DEFAULT_LOCAL_BASE_URL, type OllamaAccess } from '@agent/agent-core';
import type { OllamaStatus } from '@agent/agent-models';

import type { AgentConfig } from '../config';
import { ServiceError } from '../errors';
import { writeFileAtomic } from '../platform/atomic-write';

export const CREDENTIALS_FILE = 'credentials.json';
/** The local server's address. Apart from the key's file, which disconnecting deletes. */
const LOCAL_FILE = 'ollama-local.json';

/** credentials.json: one entry per provider. A key is used only with the URL it was saved for. */
type Credentials = { ollama?: { url: string; key: string } };

function parseCredentials(raw: string): Credentials {
  try {
    const ollama = (JSON.parse(raw) as Credentials | null)?.ollama;
    if (typeof ollama?.url === 'string' && typeof ollama.key === 'string') return { ollama };
  } catch {
    // Not JSON: as if nothing was saved.
  }
  return {};
}

/** The native address of an OpenAI-compatible one: without `/v1`. */
function withoutV1(url: string): string {
  return url.replace(/\/+$/, '').replace(/\/v1$/, '');
}

/** The address a person typed, normalized (`localhost:11434/` → `http://localhost:11434`). */
function parseAddress(raw: string): string {
  const typed = raw.trim();
  const invalid = new ServiceError('invalid', 'Enter an address like http://127.0.0.1:11434.');
  if (!typed) throw invalid;
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(typed) ? typed : `http://${typed}`);
  } catch {
    throw invalid;
  }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || url.username || url.password || url.search || url.hash) throw invalid;
  return withoutV1(url.origin + url.pathname);
}

function readLocalUrl(file: string): string | null {
  try {
    const { url } = JSON.parse(readFileSync(file, 'utf8')) as { url?: unknown };
    return typeof url === 'string' ? parseAddress(url) : null;
  } catch {
    return null;
  }
}

/**
 * The connection to Ollama: the one owner of its URLs and account key. The
 * key comes from the environment (OLLAMA_API_KEY), else from the home's
 * credentials.json, which is re-read when it changes: `auth login` in a
 * terminal applies to a running server.
 */
export class OllamaConnection {
  private readonly file: string;
  private saved: { mtimeMs: number; credentials: Credentials } | null = null;
  private readonly localFile: string;
  /** The saved local address; null = none. */
  private savedLocalUrl: string | null;

  constructor(
    private readonly config: Pick<AgentConfig, 'ollama'>,
    private readonly home: string,
  ) {
    this.file = path.join(home, CREDENTIALS_FILE);
    this.localFile = path.join(home, LOCAL_FILE);
    this.savedLocalUrl = readLocalUrl(this.localFile);
  }

  private get cloudUrl(): string {
    return this.config.ollama.cloudUrl ?? DEFAULT_CLOUD_BASE_URL;
  }

  private savedKey(): string | undefined {
    try {
      const { mtimeMs } = statSync(this.file);
      if (this.saved?.mtimeMs !== mtimeMs) {
        this.saved = { mtimeMs, credentials: parseCredentials(readFileSync(this.file, 'utf8')) };
      }
    } catch {
      this.saved = null;
    }
    const entry = this.saved?.credentials.ollama;
    return entry?.url === this.cloudUrl ? entry.key : undefined;
  }

  /** The account key, or undefined. */
  key(): string | undefined {
    return this.config.ollama.apiKey ?? this.savedKey();
  }

  access(): OllamaAccess {
    const apiKey = this.key();
    return {
      cloudUrl: this.cloudUrl,
      localUrl: `${this.local().url}/v1`,
      ...(apiKey ? { apiKey } : {}),
    };
  }

  private local(): OllamaStatus['local'] {
    const { localUrl } = this.config.ollama;
    if (localUrl) return { url: withoutV1(localUrl), source: 'environment' };
    if (this.savedLocalUrl) return { url: this.savedLocalUrl, source: 'saved' };
    return { url: withoutV1(DEFAULT_LOCAL_BASE_URL), source: 'default' };
  }

  /** What the UI shows; never the key. */
  status(): OllamaStatus {
    const source = this.config.ollama.apiKey ? 'environment' : this.savedKey() ? 'saved' : null;
    return {
      cloud: {
        // A server of the user's own (OLLAMA_BASE_URL) may need no key.
        connected: source !== null || this.cloudUrl !== DEFAULT_CLOUD_BASE_URL,
        source,
        url: this.cloudUrl,
      },
      local: this.local(),
    };
  }

  /**
   * Checks that Ollama answers at this address, then uses it. Refused while
   * `busy`: every model call reads the address, so a change would move a
   * run that is going to another server.
   */
  async setLocalUrl(raw: string, busy: () => boolean): Promise<void> {
    if (this.config.ollama.localUrl) {
      throw new ServiceError('conflict', 'The address is set by OLLAMA_LOCAL_BASE_URL. Change it there.');
    }
    const url = parseAddress(raw);
    await this.checkLocal(url);
    if (url === this.local().url) return;
    if (busy()) throw new ServiceError('conflict', 'A run is going. Change the address when it has ended.');
    // In memory first, with no wait after the check: no run can start in between.
    this.savedLocalUrl = url;
    await mkdir(this.home, { recursive: true });
    await writeFileAtomic(this.localFile, `${JSON.stringify({ url }, null, 2)}\n`);
  }

  private async checkLocal(url: string): Promise<void> {
    let ok = false;
    try {
      const response = await fetch(`${url}/api/version`, { signal: AbortSignal.timeout(5_000) });
      const body = (await response.json()) as { version?: unknown } | null;
      ok = response.ok && typeof body?.version === 'string';
    } catch {
      // Nothing there, or not Ollama.
    }
    if (!ok) throw new ServiceError('invalid', `Ollama is not running at ${url}. Start it, or check the address.`);
  }

  /** Checks the key with Ollama, then saves it. Throws `ServiceError` with the reason it was not saved. */
  async connect(rawKey: string): Promise<void> {
    const key = rawKey.trim();
    if (!key) throw new ServiceError('invalid', 'Enter your Ollama key.');
    await this.check(key);
    await mkdir(this.home, { recursive: true });
    const credentials: Credentials = { ollama: { url: this.cloudUrl, key } };
    await writeFileAtomic(this.file, `${JSON.stringify(credentials, null, 2)}\n`, 0o600);
    this.saved = null;
  }

  /** Forgets the saved key. One in the environment stays. */
  async disconnect(): Promise<void> {
    await rm(this.file, { force: true });
    this.saved = null;
  }

  /** An authenticated call: the model list is public, so it would accept any key. */
  private async check(key: string): Promise<void> {
    let status: number;
    try {
      const response = await fetch(`${this.cloudUrl.replace(/\/v1\/?$/, '').replace(/\/$/, '')}/api/balance`, {
        headers: { Authorization: `Bearer ${key}` },
        signal: AbortSignal.timeout(10_000),
      });
      status = response.status;
    } catch {
      throw new ServiceError('invalid', `Could not reach Ollama at ${this.cloudUrl}. Check your internet connection and try again.`);
    }
    if (status === 401 || status === 403) {
      throw new ServiceError('invalid', 'Ollama did not accept this key. Check that you copied all of it, and that it has not expired.');
    }
    if (status >= 500) throw new ServiceError('invalid', `Ollama has a problem right now (${status}). Try again in a minute.`);
    // Any other answer (no credit, rate limit, no balance route) is past the key check.
  }
}
