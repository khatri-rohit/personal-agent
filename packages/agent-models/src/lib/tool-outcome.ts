/**
 * Tool row / event outcome codes and legacy inference from result text.
 */

import { limitCodeOf } from './limits.js';

export type ToolOutcome = 'ok' | 'error' | 'failed' | 'refused' | 'skipped';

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
