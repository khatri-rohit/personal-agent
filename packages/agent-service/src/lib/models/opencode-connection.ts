/** The connection to OpenCode: the one owner of its address and key. One key serves both offers, pay as you go and Go. */

import { openCodeRoot, type ProviderAccess } from '@agent/agent-core';
import { PRODUCT, type GoUsage, type OpenCodeId, type OpenCodeStatus } from '@agent/agent-models';

import type { AgentConfig } from '../config';
import { ServiceError } from '../errors';
import { CredentialsFile } from './credentials-file';
import { fetchGoUsage } from './opencode-usage';

const DEFAULT_URL = 'https://opencode.ai/inference';

/** The page asks every minute, in every tab. */
const GO_USAGE_TTL_MS = 30_000;

export class OpenCodeConnection {
  private readonly credentials: CredentialsFile;
  readonly url: string;
  private readonly userAgent: string;
  private go: { key: string; at: number; usage: OpenCodeStatus['go'] } | null = null;

  constructor(
    private readonly config: Pick<AgentConfig, 'openCode'>,
    home: string,
    productVersion: string | null,
  ) {
    this.credentials = new CredentialsFile(home);
    this.url = (config.openCode.url ?? DEFAULT_URL).replace(/\/+$/, '');
    this.userAgent = `${PRODUCT.packageName}/${productVersion ?? 'dev'}`;
  }

  key(): string | undefined {
    return this.config.openCode.apiKey ?? this.credentials.key('opencode', this.url);
  }

  /** Where the key is from, without asking OpenCode. */
  source(): OpenCodeStatus['source'] {
    if (this.config.openCode.apiKey) return 'environment';
    return this.key() ? 'saved' : null;
  }

  async status(): Promise<OpenCodeStatus> {
    const key = this.key();
    if (key && (this.go?.key !== key || Date.now() - this.go.at > GO_USAGE_TTL_MS))
      this.go = { key, at: Date.now(), usage: await this.goUsage().catch(() => null) };
    return { source: this.source(), url: this.url, go: key ? (this.go?.usage ?? null) : null };
  }

  access(provider: OpenCodeId, apiKey = this.key()): ProviderAccess {
    return {
      url: `${this.url}${provider === 'opencode-go' ? '/go' : ''}/openai/v1`,
      ...(apiKey ? { apiKey } : {}),
      userAgent: this.userAgent,
    };
  }

  /** Check the key with OpenCode, for free, then save it. */
  async connect(rawKey: string): Promise<OpenCodeStatus> {
    const key = rawKey.trim();
    if (!key) throw new ServiceError('invalid', 'Enter your OpenCode key.');
    await this.check(key);
    await this.credentials.save('opencode', { url: this.url, key });
    return this.status();
  }

  async disconnect(): Promise<void> {
    await this.credentials.remove('opencode');
  }

  /** The Go limits as OpenCode counts them; 'none' without a Go plan. */
  goUsage(): Promise<GoUsage | 'none'> {
    return fetchGoUsage(this.access('opencode-go'));
  }

  private async check(key: string): Promise<void> {
    const { url, userAgent } = this.access('opencode', key);
    let status: number;
    try {
      const response = await fetch(`${openCodeRoot(url)}/v1/models`, {
        headers: { Authorization: `Bearer ${key}`, ...(userAgent ? { 'User-Agent': userAgent } : {}) },
        signal: AbortSignal.timeout(10_000),
      });
      status = response.status;
    } catch {
      throw new ServiceError('invalid', `Could not reach OpenCode at ${this.url}. Check your internet connection and try again.`);
    }
    if (status === 401)
      throw new ServiceError('invalid', 'OpenCode did not accept this key. Check that you copied all of it, and that it has not expired.');
    if (status === 403)
      throw new ServiceError('invalid', 'This key may not list models. Create one with the "Models only" permission.');
    if (status !== 200)
      throw new ServiceError('invalid', `OpenCode has a problem right now (${status}). Try again in a minute.`);
  }
}
