/**
 * Tool row / event outcome codes and legacy inference from result text.
 */

import { limitCodeOf } from './limits';

/**
 * How a tool call ended. `skipped` and `refused`: it never ran. `unknown`: it
 * was running when the run stopped or gave up waiting, so what it did is not known.
 */
export type ToolOutcome =
  | 'ok'
  | 'error'
  | 'failed'
  | 'refused'
  | 'skipped'
  | 'unknown';

/** What the model reads for a call whose end nobody saw. It says so, and never that the call did not run. */
export function noResultText(why: string): string {
  return `No result: ${why}. Whether it took effect is not known; check before you rely on it or run it again.`;
}

/** The same for a call the ledger has no result for: the process ended first. */
export const CALL_CUT_OFF_TEXT = noResultText(
  'the run stopped before this call reported',
);

export function legacyToolOutcome(content: string): ToolOutcome {
  if (content.startsWith('Tool execution failed:')) return 'failed';
  const code = limitCodeOf(content);
  const detail = code ? content.slice(code.length + 1).trimStart() : content;
  if (
    detail.startsWith('Skipped:') ||
    detail.startsWith('User skipped this choice.')
  ) {
    return 'skipped';
  }
  if (
    code ||
    detail.startsWith('Blocked:') ||
    detail.startsWith('Invalid tool arguments.') ||
    detail.startsWith('Unsupported tool call type.') ||
    /^Tool ".*" does not exist\.$/.test(detail)
  ) {
    return 'refused';
  }
  return 'ok';
}
