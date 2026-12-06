/**
 * Live run has two user-visible modes: the model is thinking, or the
 * harness is doing work (tools, delegates, compaction). Waiting for the
 * user is not a mode of the agent — it is a pause.
 */
export type LiveMode = 'thinking' | 'doing' | 'waiting';

export function liveMode(input: {
  isRunning: boolean;
  waiting: boolean;
  acting: boolean;
}): LiveMode | null {
  if (!input.isRunning) return null;
  if (input.waiting) return 'waiting';
  if (input.acting) return 'doing';
  return 'thinking';
}

export function liveModeLabel(mode: LiveMode): string {
  if (mode === 'waiting') return 'Waiting for your answer';
  if (mode === 'doing') return 'Working';
  return 'Thinking';
}

export function isLiveCursorMode(
  mode: LiveMode | null,
): mode is Exclude<LiveMode, 'waiting'> {
  return mode === 'thinking' || mode === 'doing';
}

/** `thinking-orbs` states: breathing = inward; working = acting. */
export const LIVE_ORB_STATE = {
  thinking: 'breathing',
  doing: 'working',
} as const;
