import {
  isPauseStop,
  isResumableStop,
  limitCodeOf,
  RUN_CANCELLED_REASON,
  RUN_INTERRUPTED_REASON,
} from '@agent/agent-models';

/** Human sentence for each limit code; detail stays in the title tooltip. */
const LIMIT_LABELS: Record<string, string> = {
  'limit.repeat': 'The assistant kept repeating itself, so the run stopped.',
  'limit.tools': 'Tool budget reached.',
  'limit.read_storm': 'Too many reads without progress, so the run stopped.',
  'limit.terminal': 'The run hit a terminal limit.',
  'limit.unknown': 'The run stopped for an unknown reason.',
  'limit.outcome': 'A tool kept returning the same result, so the run stopped.',
  'limit.iterations': 'Step limit reached.',
  'limit.plan': 'The plan gate stopped this run.',
  'limit.finish': 'The answer was cut off before it finished, so it may be incomplete.',
  'limit.tokens': 'Token budget reached.',
  'limit.wall': 'Time limit reached.',
  'limit.research': 'Research budget reached.',
  'limit.capacity':
    'Your Ollama account ran low — the run paused, nothing was lost.',
  'limit.context': 'The conversation filled the context window; it is compacted before the next run.',
};

/**
 * Turn a stop reason into a sentence the user can act on. Resumable stops
 * append the Continue hint; the raw reason stays available for the tooltip.
 */
export function stopReasonLabel(reason: string): string {
  if (reason === RUN_CANCELLED_REASON) return 'You stopped this run.';
  if (reason === RUN_INTERRUPTED_REASON) return reason;
  if (isPauseStop(reason)) {
    const detail = reason.slice(reason.indexOf(':') + 1).trim();
    return `Paused: ${detail || 'usage limit reached'}. Nothing was lost; resume once it resets.`;
  }
  const code = limitCodeOf(reason);
  if (!code) return reason;
  const base = LIMIT_LABELS[code] ?? 'The run stopped early.';
  return isResumableStop(reason) ? `${base} Continue to keep going.` : base;
}

export function isUserCancelled(reason: string): boolean {
  return reason === RUN_CANCELLED_REASON;
}
