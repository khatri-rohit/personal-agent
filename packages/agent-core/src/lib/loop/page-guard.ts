/** Circles on web pages: equal arguments are not a repeat; a new page is progress. */
import { BROWSER_LIMITS } from '@agent/agent-models';

export type PageVerdict = 'run' | 'note' | 'stop';

/** Tracks page views this run and how many tries landed on no new page. */
export class PageGuard {
  private readonly seen = new Set<string>();
  private readonly tries = new Map<string, number>();
  private sinceNewPage = 0;

  record(call: {
    key: string;
    viewId: string | null;
    waits: boolean;
    observe?: boolean;
  }): { newPage: boolean; verdict: PageVerdict; tries: number } {
    const newPage = call.viewId !== null && !this.seen.has(call.viewId);
    if (call.viewId !== null && newPage) {
      this.seen.add(call.viewId);
      this.tries.clear();
      this.sinceNewPage = 0;
    } else if (!call.waits && !call.observe) {
      this.sinceNewPage += 1;
    }
    if (call.waits || call.observe)
      return { newPage, verdict: 'run', tries: 0 };
    const tries = (this.tries.get(call.key) ?? 0) + 1;
    this.tries.set(call.key, tries);
    return {
      newPage,
      verdict:
        tries >= BROWSER_LIMITS.stopAfter
          ? 'stop'
          : tries >= BROWSER_LIMITS.noteAfter
            ? 'note'
            : 'run',
      tries,
    };
  }

  workspaceChanged(): void {
    this.tries.clear();
  }

  inputs(): Record<string, number> {
    return {
      pagesSeen: this.seen.size,
      callsSinceNewPage: this.sinceNewPage,
    };
  }
}
