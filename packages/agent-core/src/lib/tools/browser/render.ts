import {
  BROWSER_LIMITS,
  type BrowserFailure,
  type BrowserResult,
  type ToolContext,
} from '@agent/agent-models';

import { envelopeUntrustedWeb, UNTRUSTED_WEB_BEGIN } from '../web/trust';

/** One page call as its result names it. */
export type PageCall = {
  /** The tool and its ref, key or action. Never text from the page. */
  label: string;
  shows: 'always' | 'last' | 'never';
};

/** Says that the result carries the page. Written before the untrusted block only. */
const PAGE_VIEW_LINE = 'Page view:';

const WHY: Record<BrowserFailure, string> = {
  not_set_up:
    'the browser is not set up. Ask the user to run `pa browser setup` in a terminal. Do the rest of the task without it.',
  not_connected:
    'Chrome did not connect. Ask the user to check that Chrome is open with the Playwright Extension, or to run `pa browser setup` again. Do not retry in this run.',
  stopped: 'the browser connection stopped. The next call connects again.',
  timeout: 'no answer in time.',
  own_page:
    "this tab shows the harness's own page, which you cannot read or use. Open another page, or select another tab.",
  failed: 'see the reason below.',
};

/** The whole result holds a page view (the harness's lines say so, not the page's text). */
export function holdsPageView(result: string): boolean {
  const own = result.split(UNTRUSTED_WEB_BEGIN, 1)[0] ?? '';
  return own.split('\n').includes(PAGE_VIEW_LINE);
}

/** Did the call do what was asked? Read from the harness's own first line. */
export function pageCallFailed(result: string): boolean {
  return /^[^\n]*: (?:failed|not done): /.test(result);
}

function cut(snapshot: string): string {
  const max = BROWSER_LIMITS.viewMaxChars;
  if (snapshot.length <= max) return snapshot;
  const lineEnd = snapshot.lastIndexOf('\n', max);
  const shown = snapshot.slice(0, lineEnd > 0 ? lineEnd : max);
  return `${shown}\n\n(page cut at ${shown.length.toLocaleString('en-US')} of ${snapshot.length.toLocaleString('en-US')} characters. Use browser_find for one item, or browser_snapshot with target or depth.)`;
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, ' ').trim().slice(0, 500);
}

/**
 * What the model reads for a page call. The harness's own lines come first:
 * the first one is what remains when the result leaves the prompt. Everything
 * the site controls (names, titles, box texts, file names, errors that quote
 * them) is inside the untrusted block. `refused`: the call was not made.
 */
export function renderResult(
  call: PageCall,
  result: BrowserResult,
  ctx: ToolContext,
  refused?: string,
): string {
  const failed = refused !== undefined || result.failure !== null;
  const head =
    refused !== undefined
      ? `${call.label}: not done: ${refused}`
      : result.failure !== null
        ? `${call.label}: failed: ${WHY[result.failure]}`
        : `${call.label}: done.`;
  const place = ctx.page
    ? ctx.page.place({ shows: call.shows, failed, view: result.view })
    : result.view && (failed || call.shows !== 'never')
      ? 'full'
      : 'none';

  const lines = [head, ...result.notes];
  if (result.dialog) {
    lines.push(
      `A ${result.dialog.kind} box is open on the page. Nothing else works until it is answered with browser_handle_dialog.`,
    );
  }
  if (result.view && !result.view.snapshot && place !== 'none') {
    lines.push('The tab is blank.');
  } else if (place === 'unchanged') {
    lines.push('The page is the same as in the last page view above.');
  } else if (place === 'full') {
    lines.push(PAGE_VIEW_LINE);
  }

  const body = [
    result.text,
    ...result.events,
    result.dialog && `Text of the box: ${result.dialog.message}`,
    result.tabs && place !== 'none' && `Open tabs:\n${result.tabs}`,
    result.view?.snapshot &&
      place === 'full' &&
      `Title: ${oneLine(result.view.title)}\n\n${cut(result.view.snapshot)}`,
  ].filter((part) => typeof part === 'string' && part !== '');
  if (body.length === 0) return lines.join('\n');
  const source = oneLine(result.view?.url ?? result.dialog?.url ?? '');
  return `${lines.join('\n')}\n${envelopeUntrustedWeb('browser', source || 'browser', body.join('\n\n'))}`;
}
