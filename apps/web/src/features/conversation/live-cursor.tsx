'use client';

import { ThinkingOrb } from 'thinking-orbs';
import { LIVE_ORB_STATE, liveModeLabel, type LiveMode } from './live-mode';

/**
 * Heartbeat at the live edge of the turn: stream and tool rows sit above
 * it. One orb, two states — thinking vs doing.
 */
export function LiveCursor({ mode }: { mode: Exclude<LiveMode, 'waiting'> }) {
  return (
    <div
      className="flex h-5 items-center gap-2 pt-0.5"
      role="status"
      aria-live="polite"
    >
      <ThinkingOrb
        className="block shrink-0"
        state={LIVE_ORB_STATE[mode]}
        size={20}
        theme="auto"
      />
      <span className="type-ui text-muted-foreground">
        {liveModeLabel(mode)}
      </span>
    </div>
  );
}
