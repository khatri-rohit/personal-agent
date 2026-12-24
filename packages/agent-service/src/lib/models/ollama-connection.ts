/**
 * Ollama URLs and saved API key; credentials file under the agent home.
 */

import { readFileSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import path from 'node:path';

import {
  DEFAULT_CLOUD_BASE_URL,
  DEFAULT_LOCAL_BASE_URL,
  type ProviderAccess,
} from '@agent/agent-core';
import type { OllamaId, OllamaStatus } from '@agent/agent-models';

import type { AgentConfig } from '../config';
import { ServiceError } from '../errors';
import { writeJsonAtomic } from '../platform/atomic-write';
import { CredentialsFile } from './credentials-file';

const LOCAL_FILE = 'ollama-local.json';

function withoutV1(url: string): string {
  return url.replace(/\/+$/, '').replace(/\/v1$/, '');
}

function parseAddress(raw: string): string {
  const typed = raw.trim();
  const invalid = new ServiceError(
    'invalid',
    'Enter an address like http://127.0.0.1:11434.',
  );
  if (!typed) throw invalid;
  let url: URL;
  try {
    url = new URL(
      /^[a-z][a-z0-9+.-]*:\/\//i.test(typed) ? typed : `http://${typed}`,
    );
  } catch {
    throw invalid;
  }
  if (
    (url.protocol !== 'http:' && url.protocol !== 'https:') ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw invalid;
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
 * key comes from the environment (OLLAMA_API_KEY), else from the saved keys.
 */
export class OllamaConnection {
  private readonly credentials: CredentialsFile;
  private readonly localFile: string;
  private savedLocalUrl: string | null;

  constructor(
    private readonly config: Pick<AgentConfig, 'ollama'>,
    private readonly home: string,
  ) {
    this.credentials = new CredentialsFile(home);
    this.localFile = path.join(home, LOCAL_FILE);
    this.savedLocalUrl = readLocalUrl(this.localFile);
  }

  private get cloudUrl(): string {
    return this.config.ollama.cloudUrl ?? DEFAULT_CLOUD_BASE_URL;
  }

  private savedKey(): string | undefined {
    return this.credentials.key('ollama', this.cloudUrl);
  }

  key(): string | undefined {
    return this.config.ollama.apiKey ?? this.savedKey();
  }

  access(provider: OllamaId): ProviderAccess {
    if (provider === 'local') return { url: `${this.local().url}/v1` };
    const apiKey = this.key();
    return { url: this.cloudUrl, ...(apiKey ? { apiKey } : {}) };
  }

  private local(): OllamaStatus['local'] {
    const { localUrl } = this.config.ollama;
    if (localUrl) return { url: withoutV1(localUrl), source: 'environment' };
    if (this.savedLocalUrl) return { url: this.savedLocalUrl, source: 'saved' };
    return { url: withoutV1(DEFAULT_LOCAL_BASE_URL), source: 'default' };
  }

  status(): OllamaStatus {
    const source = this.config.ollama.apiKey
      ? 'environment'
      : this.savedKey()
        ? 'saved'
        : null;
    return {
      cloud: {
        connected: source !== null || this.cloudUrl !== DEFAULT_CLOUD_BASE_URL,
        source,
        url: this.cloudUrl,
      },
      local: this.local(),
    };
  }

  async setLocalUrl(raw: string, busy: () => boolean): Promise<void> {
    if (this.config.ollama.localUrl) {
      throw new ServiceError(
        'conflict',
        'The address is set by OLLAMA_LOCAL_BASE_URL. Change it there.',
      );
    }
    const url = parseAddress(raw);
    await this.checkLocal(url);
    if (url === this.local().url) return;
    if (busy())
      throw new ServiceError(
        'conflict',
        'A run is going. Change the address when it has ended.',
      );
    this.savedLocalUrl = url;
    await mkdir(this.home, { recursive: true });
    await writeJsonAtomic(this.localFile, { url });
  }

  private async checkLocal(url: string): Promise<void> {
    let ok = false;
    try {
      const response = await fetch(`${url}/api/version`, {
        signal: AbortSignal.timeout(5_000),
      });
      const body = (await response.json()) as { version?: unknown } | null;
      ok = response.ok && typeof body?.version === 'string';
    } catch {}
    if (!ok)
      throw new ServiceError(
        'invalid',
        `Ollama is not running at ${url}. Start it, or check the address.`,
      );
  }

  async connect(rawKey: string): Promise<void> {
    const key = rawKey.trim();
    if (!key) throw new ServiceError('invalid', 'Enter your Ollama key.');
    await this.check(key);
    await this.credentials.save('ollama', { url: this.cloudUrl, key });
  }

  async disconnect(): Promise<void> {
    await this.credentials.remove('ollama');
  }

  private async check(key: string): Promise<void> {
    let status: number;
    try {
      const response = await fetch(
        `${this.cloudUrl.replace(/\/v1\/?$/, '').replace(/\/$/, '')}/api/balance`,
        {
          headers: { Authorization: `Bearer ${key}` },
          signal: AbortSignal.timeout(10_000),
        },
      );
      status = response.status;
    } catch {
      throw new ServiceError(
        'invalid',
        `Could not reach Ollama at ${this.cloudUrl}. Check your internet connection and try again.`,
      );
    }
    if (status === 401 || status === 403) {
      throw new ServiceError(
        'invalid',
        'Ollama did not accept this key. Check that you copied all of it, and that it has not expired.',
      );
    }
    if (status >= 500)
      throw new ServiceError(
        'invalid',
        `Ollama has a problem right now (${status}). Try again in a minute.`,
      );
  }
}
