'use client';

import { useEffect, useState } from 'react';
import type { ThreadPlan } from '@agent/agent-models';
import { planProgressLabel } from './thread-plan-card';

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
 * Composer-adjacent chrome: a pause for the user, or elapsed time and
 * plan progress. The thinking/doing heartbeat lives on the live cursor
 * in the turn, not here.
 */
export function LiveDock({
  waiting,
  plan,
  runStartedAt,
}: {
  waiting: boolean;
  plan: ThreadPlan | null;
  runStartedAt?: string;
}) {
  const now = useCoarseNow(!waiting);
  const started = runStartedAt ? Date.parse(runStartedAt) : NaN;
  const elapsed =
    !waiting && Number.isFinite(started)
      ? coarseElapsed(Math.max(0, now - started))
      : null;

  const planLabel = planProgressLabel(plan);
  const parts = [elapsed, planLabel].filter((part): part is string =>
    Boolean(part),
  );

  if (!waiting && parts.length === 0) return null;

  return (
    <div className="relative z-10 px-4 pt-2 sm:px-6">
      <div className="reading-text-width">
        <div
          className="type-ui flex h-8 w-full min-w-0 items-center gap-2 rounded-lg border border-border/60 bg-card px-3 text-left text-muted-foreground"
          role="status"
          aria-live="polite"
        >
          {waiting ? (
            <>
              <span className="size-1.5 shrink-0 rounded-full bg-primary" />
              <span className="shrink-0 text-foreground">
                Waiting for your answer
              </span>
            </>
          ) : null}
          {parts.length > 0 ? (
            <span className="type-caption min-w-0 flex-1 truncate tabular-nums text-subtle-foreground">
              {parts.join(' · ')}
            </span>
          ) : (
            <span className="flex-1" />
          )}
        </div>
      </div>
    </div>
  );
}
