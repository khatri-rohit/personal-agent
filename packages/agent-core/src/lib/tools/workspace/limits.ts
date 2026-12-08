import {
  DIFF_MAX_CHARS,
  GLOB_MAX_RESULTS,
  GREP_WINDOW,
  READ_WINDOW,
  TERMINAL_WINDOW,
  WALK_MAX_FILES,
  liveResultCapChars,
} from '@agent/agent-models';

/**
 * Tool windows come from the harness limits module (agent-models), so the
 * live cap, read dedupe and these tools agree on one value per quantity.
 */
export const WORKSPACE_READ_MAX_CHARS = READ_WINDOW.maxChars;
export const WORKSPACE_READ_MAX_LINES = READ_WINDOW.maxLines;
export const WORKSPACE_READ_MAX_LOAD_BYTES = READ_WINDOW.maxLoadBytes;
/**
 * Windows narrower than this are widened on files too large to return
 * whole: every extra call re-sends the whole prompt, which costs far more
 * than the extra lines.
 */
export const WORKSPACE_READ_MIN_LINES = READ_WINDOW.minLines;
export const WORKSPACE_TERMINAL_MAX_CHARS = TERMINAL_WINDOW.maxChars;
export const WORKSPACE_TERMINAL_TIMEOUT_MS = TERMINAL_WINDOW.timeoutMs;
export const WORKSPACE_GREP_MAX_MATCHES = GREP_WINDOW.maxMatches;
export const WORKSPACE_GREP_LINE_MAX_CHARS = GREP_WINDOW.lineMaxChars;
export const WORKSPACE_GREP_MAX_CHARS = GREP_WINDOW.maxChars;
export { liveResultCapChars };
export const WORKSPACE_GREP_MAX_CONTEXT = GREP_WINDOW.maxContext;
export const WORKSPACE_GLOB_MAX_RESULTS = GLOB_MAX_RESULTS;
export const WORKSPACE_WALK_MAX_FILES = WALK_MAX_FILES;
export const WORKSPACE_DIFF_MAX_CHARS = DIFF_MAX_CHARS;
