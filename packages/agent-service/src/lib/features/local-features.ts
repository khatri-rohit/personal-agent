/**
 * Probes optional local services (Speaches voice, System 1) and caches availability.
 */

import { callSystem1 } from '@agent/agent-core';
import type { LocalFeatures } from '@agent/agent-models';

import type { AgentConfig } from '../config';

const FRESH_MS = 10_000;
const LIST_TIMEOUT_MS = 1_500;
const WARM_UP_MS = 60_000;

class Probe<T> {
  private at = -Infinity;
  private asking: Promise<void> | null = null;

  constructor(
    private readonly name: string,
    public known: T,
    private readonly none: T,
    private readonly ask: () => Promise<T>,
  ) {}

  refresh(): Promise<void> {
    if (Date.now() - this.at < FRESH_MS) return Promise.resolve();
    this.asking ??= this.ask()
      .catch(() => this.none)
      .then((answer) => {
        if (JSON.stringify(answer) !== JSON.stringify(this.known)) console.log(`[features] ${this.name}: ${JSON.stringify(answer)}`);
        this.known = answer;
        this.at = Date.now();
      })
      .finally(() => {
        this.asking = null;
      });
    return this.asking;
  }

  failed(): void {
    this.known = this.none;
    this.at = Date.now();
  }
}

function isLoopback(url: string): boolean {
  try {
    return ['localhost', '127.0.0.1', '[::1]'].includes(new URL(url).hostname);
  } catch {
    return false;
  }
}

async function listJson(url: string): Promise<unknown> {
  const response = await fetch(url, { signal: AbortSignal.timeout(LIST_TIMEOUT_MS) });
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  return response.json();
}

function idsIn(rows: unknown, key: 'id' | 'name'): string[] {
  return Array.isArray(rows) ? rows.map((row) => String((row as Record<string, unknown> | null)?.[key])) : [];
}

/**
 * Which optional local features work right now. Audio and run state go only
 * to a service on this computer that lists the exact model: the ports are
 * common ones, and another program may answer there. Nothing on the way to a
 * run or a start waits for a check.
 */
export class FeatureChecks {
  private readonly speaches: Probe<{ stt: boolean; tts: boolean }>;
  private readonly scorer: Probe<boolean>;

  constructor(
    private readonly config: Pick<AgentConfig, 'voice' | 'system1'>,
    private readonly browserReady: () => boolean = () => false,
  ) {
    const none = { stt: false, tts: false };
    this.speaches = new Probe('speaches', none, none, () => this.askSpeaches());
    this.scorer = new Probe('system1', false, false, () => this.askScorer());
  }

  private async askSpeaches(): Promise<{ stt: boolean; tts: boolean }> {
    const { baseUrl, stt, tts } = this.config.voice;
    if ((stt.off && tts.off) || !isLoopback(baseUrl)) return { stt: false, tts: false };
    const models = idsIn((await listJson(`${baseUrl}/v1/models`) as { data?: unknown } | null)?.data, 'id');
    return { stt: !stt.off && models.includes(stt.model), tts: !tts.off && models.includes(tts.model) };
  }

  private async askScorer(): Promise<boolean> {
    const client = this.config.system1?.client;
    if (!client || !isLoopback(client.url)) return false;
    const models = idsIn((await listJson(`${new URL(client.url).origin}/api/tags`) as { models?: unknown } | null)?.models, 'name');
    if (!models.includes(client.model)) return false;
    if (this.scorer.known) return true;
    const warm = await callSystem1({ ...client, timeoutMs: WARM_UP_MS }, 'warm-up', {
      ready: {
        type: 'noul',
        instructions: 'Is this a warm-up request?',
        criteria: { true: 'It is a warm-up request.', false: 'It is not.' },
      },
    });
    return warm.ok;
  }

  now(): LocalFeatures {
    void this.speaches.refresh();
    void this.scorer.refresh();
    const { stt, tts } = this.speaches.known;
    return {
      dictation: this.config.voice.stt.off ? 'off' : stt ? 'speaches' : 'browser',
      listen: tts,
      system1: this.scorer.known && this.config.system1?.mode === 'enforce',
      browser: this.browserReady(),
    };
  }

  async check(): Promise<LocalFeatures> {
    await this.speaches.refresh();
    return this.now();
  }

  scorerReady(): boolean {
    void this.scorer.refresh();
    return this.scorer.known;
  }

  speachesFailed(): void {
    this.speaches.failed();
  }
}
