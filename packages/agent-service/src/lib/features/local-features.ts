import { callSystem1 } from '@agent/agent-core';
import type { LocalFeatures } from '@agent/agent-models';

import type { AgentConfig } from '../config';

/** How long an answer stands before the next question asks the service again. */
const FRESH_MS = 10_000;
/** A service on this computer lists its models in milliseconds. */
const LIST_TIMEOUT_MS = 1_500;
/** Loading the scorer's model for the first time. */
const WARM_UP_MS = 60_000;

/** One service: its last known answer, re-asked in the background. */
class Probe<T> {
  private at = -Infinity;
  private asking: Promise<void> | null = null;

  constructor(
    private readonly name: string,
    public known: T,
    private readonly none: T,
    private readonly ask: () => Promise<T>,
  ) {}

  /** Resolves when the known answer is fresh; never rejects. */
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

  /** A call to the service failed: it is gone until it answers again. */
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

/** The values under `rows[key]`: both services list their models as objects. */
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
    /** The browser was set up. Chrome itself is not asked. */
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
    // It just appeared: load it, so a run's first question is not a cold start.
    const warm = await callSystem1({ ...client, timeoutMs: WARM_UP_MS }, 'warm-up', {
      ready: {
        type: 'noul',
        instructions: 'Is this a warm-up request?',
        criteria: { true: 'It is a warm-up request.', false: 'It is not.' },
      },
    });
    return warm.ok;
  }

  /** The last known answers. Never waits. */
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

  /** Fresh answers about voice; the scorer's once its model has loaded. */
  async check(): Promise<LocalFeatures> {
    await this.speaches.refresh();
    return this.now();
  }

  /** The scorer answers, in any mode (`shadow` scores runs without changing them). */
  scorerReady(): boolean {
    void this.scorer.refresh();
    return this.scorer.known;
  }

  speachesFailed(): void {
    this.speaches.failed();
  }
}
