import { BROWSER_LIMITS } from '@agent/agent-models';

/** What to do after a page call: nothing, tell the model it goes in circles, or end the run. */
export type PageVerdict = 'run' | 'note' | 'stop';

/**
 * Whether a run goes in circles on web pages. A page is state the harness
 * does not own: the site and the user change it too, so equal arguments do
 * not make a repeat. What counts is what came back. Progress is a page this
 * run has not seen; the same call again with no new page since is not.
 */
export class PageGuard {
  private readonly seen = new Set<string>();
  /** Tries per call since the last new page. */
  private readonly tries = new Map<string, number>();
  private sinceNewPage = 0;

  record(call: {
    /** The tool and its arguments, without wording the model changes each time. */
    key: string;
    /** The page after the call; null when the call saw none. */
    viewId: string | null;
    /** Waiting is meant to be repeated; the run's other limits bound it. */
    waits: boolean;
    /** A screenshot or network log: not a loop, even on the same page. */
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

  /** An edit landed or a command ran: the app behind the page can behave differently now. */
  workspaceChanged(): void {
    this.tries.clear();
  }

  /** For the trace: why the guard decided as it did. */
  inputs(): Record<string, number> {
    return {
      pagesSeen: this.seen.size,
      callsSinceNewPage: this.sinceNewPage,
    };
  }
}
