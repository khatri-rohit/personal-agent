import type { BrowserView, PageContext } from '@agent/agent-models';

import { toolCallKey } from './call-identity';
import { PageGuard, type PageVerdict } from './page-guard';

/** Answer to the page calls of a turn after one of them failed. */
export const PAGE_TURN_STOPPED =
  'Not executed: an earlier action in this turn failed.';

/** What the loop needs from a page call that returned. */
export type PageOutcome = {
  /** The call led to a page this run had not seen. */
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
  /** The view the model was shown last, and the result that holds it. */
  private shown: { id: string; toolCallId: string } | null = null;
  private viewShown = false;
  /** This turn: page calls not returned yet, whether the model is owed a view, and a failure. */
  private left = 0;
  /** Remaining calls whose result may carry the page (`shows` is not `never`). */
  private showing = 0;
  private owed = false;
  private failed = false;

  /** `inPrompt`: the result of this call is still in the prompt, whole. */
  constructor(private readonly inPrompt: (toolCallId: string) => boolean) {}

  startTurn(pageCalls: number, showingCalls = pageCalls): void {
    this.left = pageCalls;
    this.showing = showingCalls;
    this.owed = false;
    this.failed = false;
  }

  /** The model was shown a page in this run, whether or not it is still in the prompt. */
  hasShownPage(): boolean {
    return this.viewShown;
  }

  /** Page calls build on each other: after a failure the rest of the turn's are not run. */
  turnFailed(): boolean {
    return this.failed;
  }

  /** A page call ended without a result: the rest of the turn cannot build on it. */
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
        // One view per turn, on the last call that shows the page. A failed
        // call gets one too: it is the last that runs, and the page says
        // what went wrong. A screenshot does not take the owed view.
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
    // "Above" must be true: the view can have left the prompt since.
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

  /** A page call returned: judge it by the page that came back. */
  settle(call: {
    toolCallId: string;
    toolName: string;
    args: Record<string, unknown>;
    waits: boolean;
    observe?: boolean;
  }): PageOutcome {
    const viewId = this.viewIds.get(call.toolCallId) ?? null;
    this.viewIds.delete(call.toolCallId);
    // `element` is the model's own wording; a new wording is the same click.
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
