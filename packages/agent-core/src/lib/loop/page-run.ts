/** Per-run browser pages: views in prompt, turn gating, and circle detection. */
import type { BrowserView, PageContext } from '@agent/agent-models';

import { toolCallKey } from '../tools/call-identity';
import { PageGuard, type PageVerdict } from './page-guard';

/** Answer to the page calls of a turn after one of them failed. */
export const PAGE_TURN_STOPPED =
  'Not executed: an earlier action in this turn failed.';

export type PageOutcome = {
  newPage: boolean;
  verdict: PageVerdict;
  tries: number;
  inputs: Record<string, number>;
};

/**
 * What one run knows about its web pages: which view the model can still read
 * in the prompt, whether this turn's page calls go on, the sites the user
 * refused, and whether the run goes in circles. The page itself belongs to
 * the host's browser session.
 */
export class PageRun {
  private readonly guard = new PageGuard();
  private readonly refusedSites = new Set<string>();
  private readonly viewIds = new Map<string, string | null>();
  private shown: { id: string; toolCallId: string } | null = null;
  private viewShown = false;
  private left = 0;
  private showing = 0;
  private owed = false;
  private failed = false;

  constructor(private readonly inPrompt: (toolCallId: string) => boolean) {}

  startTurn(pageCalls: number, showingCalls = pageCalls): void {
    this.left = pageCalls;
    this.showing = showingCalls;
    this.owed = false;
    this.failed = false;
  }

  hasShownPage(): boolean {
    return this.viewShown;
  }

  turnFailed(): boolean {
    return this.failed;
  }

  threw(): void {
    this.left -= 1;
    this.failed = true;
  }

  workspaceChanged(): void {
    this.guard.workspaceChanged();
  }

  contextFor(toolCallId: string): PageContext {
    return {
      refused: (origin) => this.refusedSites.has(origin),
      refuse: (origin) => void this.refusedSites.add(origin),
      place: ({ shows, failed, view }) => {
        this.left -= 1;
        this.failed ||= failed;
        this.viewIds.set(toolCallId, view?.id ?? null);
        if (shows !== 'never') {
          this.showing -= 1;
          this.owed = true;
        }
        const due =
          shows === 'always' ||
          failed ||
          (shows !== 'never' && this.showing <= 0 && this.owed);
        return view && due ? this.placeView(view, toolCallId, shows) : 'none';
      },
    };
  }

  private placeView(
    view: BrowserView,
    toolCallId: string,
    shows: 'always' | 'last' | 'never',
  ): 'full' | 'unchanged' {
    if (
      shows !== 'always' &&
      this.shown?.id === view.id &&
      this.inPrompt(this.shown.toolCallId)
    ) {
      return 'unchanged';
    }
    this.shown = { id: view.id, toolCallId };
    this.viewShown = true;
    return 'full';
  }

  settle(call: {
    toolCallId: string;
    toolName: string;
    args: Record<string, unknown>;
    waits: boolean;
    observe?: boolean;
  }): PageOutcome {
    const viewId = this.viewIds.get(call.toolCallId) ?? null;
    this.viewIds.delete(call.toolCallId);
    const same = { ...call.args };
    delete same.element;
    return {
      ...this.guard.record({
        key: toolCallKey(call.toolName, same),
        viewId,
        waits: call.waits,
        ...(call.observe ? { observe: true } : {}),
      }),
      inputs: this.guard.inputs(),
    };
  }
}
