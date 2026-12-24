/** The connection to OpenCode: the one owner of its address and key. One key serves both offers, pay as you go and Go. */

import { openCodeRoot, type ProviderAccess } from '@agent/agent-core';
import { PRODUCT, type OpenCodeId } from '@agent/agent-models';

import type { AgentConfig } from '../config';
import { ServiceError } from '../errors';
import { CredentialsFile } from './credentials-file';
import { fetchGoUsage, type GoUsage } from './opencode-usage';

const DEFAULT_URL = 'https://opencode.ai/inference';

export type OpenCodeStatus = {
  source: 'environment' | 'saved' | null;
  url: string;
};

/** What a key can use. `null` = OpenCode did not say. */
export type GoPlan = 'active' | 'none' | null;

export class OpenCodeConnection {
  private readonly credentials: CredentialsFile;
  private readonly url: string;
  private readonly userAgent: string;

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

  status(): OpenCodeStatus {
    const { apiKey } = this.config.openCode;
    return { source: apiKey ? 'environment' : this.key() ? 'saved' : null, url: this.url };
  }

  access(provider: OpenCodeId, apiKey = this.key()): ProviderAccess {
    return {
      url: `${this.url}${provider === 'opencode-go' ? '/go' : ''}/openai/v1`,
      ...(apiKey ? { apiKey } : {}),
      userAgent: this.userAgent,
    };
  }

  /** Check the key with OpenCode, for free, then save it. Returns whether it has a Go plan. */
  async connect(rawKey: string): Promise<GoPlan> {
    const key = rawKey.trim();
    if (!key) throw new ServiceError('invalid', 'Enter your OpenCode key.');
    await this.check(key);
    await this.credentials.save('opencode', { url: this.url, key });
    return this.goPlan();
  }

  async disconnect(): Promise<void> {
    await this.credentials.remove('opencode');
  }

  /** The Go limits as OpenCode counts them; 'none' without a Go plan. */
  goUsage(): Promise<GoUsage | 'none'> {
    return fetchGoUsage(this.access('opencode-go'));
  }

  async goPlan(): Promise<GoPlan> {
    try {
      return (await this.goUsage()) === 'none' ? 'none' : 'active';
    } catch {
      return null;
    }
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
