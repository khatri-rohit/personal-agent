/** What one parent run has out with sub-agents: slots, briefs in progress, and promised tokens. */
import type { SubagentResult } from '@agent/agent-models';

import { overlappingPath } from '../policy';
import type { SiblingBrief } from './prompt';

/** At most `max` children at once; the rest wait in order. */
class Slots {
  private active = 0;
  private readonly queue: (() => void)[] = [];

  constructor(private readonly max: number) {}

  /** Resolves when a slot is free; rejects when the parent stops first. */
  async acquire(signal: AbortSignal): Promise<void> {
    if (this.active < this.max) {
      this.active += 1;
      return;
    }
    await new Promise<void>((resolve, reject) => {
      const grant = () => {
        signal.removeEventListener('abort', onAbort);
        this.active += 1;
        resolve();
      };
      const onAbort = () => {
        const index = this.queue.indexOf(grant);
        if (index >= 0) this.queue.splice(index, 1);
        reject(new Error('Run cancelled'));
      };
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });
      this.queue.push(grant);
    });
  }

  release(): void {
    this.active -= 1;
    this.queue.shift()?.();
  }
}

export class ParentDesk {
  readonly slots: Slots;
  /** Prompt tokens granted to children that have not finished. */
  promisedTokens = 0;
  private readonly inflight = new Map<string, Promise<SubagentResult>>();
  private readonly briefs = new Map<string, SiblingBrief>();
  /** Paths running children cover, by objective. */
  private readonly covered = new Map<string, string[]>();

  constructor(maxConcurrent: number) {
    this.slots = new Slots(maxConcurrent);
  }

  /** Nothing is out: the desk can go. */
  get empty(): boolean {
    return this.inflight.size === 0;
  }

  /** The same brief, already running: a repeat waits for its result. */
  running(key: string): Promise<SubagentResult> | undefined {
    return this.inflight.get(key);
  }

  siblings(): SiblingBrief[] {
    return [...this.briefs.values()];
  }

  /** The first running child that covers one of these paths. */
  overlap(paths: string[]): { path: string; objective: string } | null {
    for (const [objective, covered] of this.covered) {
      const path = overlappingPath(paths, covered);
      if (path) return { path, objective };
    }
    return null;
  }

  /** Keep the brief on the desk while `work` runs. */
  async track(
    key: string,
    brief: SiblingBrief,
    work: Promise<SubagentResult>,
  ): Promise<SubagentResult> {
    this.inflight.set(key, work);
    this.briefs.set(key, brief);
    if (brief.paths.length > 0) this.covered.set(brief.objective, brief.paths);
    try {
      return await work;
    } finally {
      this.inflight.delete(key);
      this.briefs.delete(key);
      if (brief.paths.length > 0) this.covered.delete(brief.objective);
    }
  }
}
