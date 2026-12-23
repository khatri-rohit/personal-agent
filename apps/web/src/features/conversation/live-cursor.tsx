'use client';

import { useEffect, useState } from 'react';
import { ThinkingOrb } from 'thinking-orbs';
import { LIVE_ORB_STATE, liveModeLabel, type LiveMode } from './live-mode';

/**
 * Vivid violet tint for the live orb: the chat theme is monochrome, so the
 * stock grayscale ink reads as "just another muted caption". The tint keeps
 * the orb's 3D depth shading and pops on both dark and light themes.
 */
const LIVE_ORB_TINT = '#8b5cf6';

/** Elapsed run time at a 5s cadence: the number is useful, the flicker isn't. */
function coarseElapsed(ms: number): string | null {
  const secs = Math.floor(ms / 5000) * 5;
  if (secs < 5) return null;
  if (secs < 60) return `${secs}s`;
  const mins = Math.floor(secs / 60);
  return `${mins}m ${String(secs % 60).padStart(2, '0')}s`;
}

function useCoarseNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const id = window.setInterval(() => setNow(Date.now()), 5000);
    return () => window.clearInterval(id);
  }, [active]);
  return now;
}

/**
 * Heartbeat at the live edge of the turn: stream, tool rows and the plan sit
 * above it. Orb, verb and elapsed clock are one status line.
 */
export function LiveCursor({
  mode,
  runStartedAt,
}: {
  mode: Exclude<LiveMode, 'waiting'>;
  runStartedAt?: string;
}) {
  const now = useCoarseNow(true);
  const started = runStartedAt ? Date.parse(runStartedAt) : NaN;
  const elapsed = Number.isFinite(started)
    ? coarseElapsed(Math.max(0, now - started))
    : null;

  return (
    <div
      className="flex h-8 min-w-0 items-center gap-2.5"
      role="status"
      aria-live="polite"
    >
      <ThinkingOrb
        className="block shrink-0"
        state={LIVE_ORB_STATE[mode]}
        size={32}
        theme="auto"
        color={LIVE_ORB_TINT}
      />
      <span className="type-ui min-w-0 truncate text-muted-foreground">
        {liveModeLabel(mode)}
        {elapsed ? (
          <span className="tabular-nums text-subtle-foreground">
            {' · '}
            {elapsed}
          </span>
        ) : null}
      </span>
    </div>
  );
}
