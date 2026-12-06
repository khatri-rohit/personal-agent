'use client';

import { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import type { ThreadPlan } from '@agent/agent-models';
import { planProgressLabel } from './thread-plan-card';
import { cn } from '@/lib/utils';

export type LivePhase = 'working' | 'compacting' | 'waiting';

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
 * Turn-taking line above the composer. A run is Working / Compacting /
 * Waiting, plus elapsed time and plan progress. The roster of who is
 * working (sub-agents, in-flight tools) lives on the session card — this
 * line does not expand.
 */
export function LiveDock({
  phase,
  plan,
  runStartedAt,
}: {
  phase: LivePhase;
  plan: ThreadPlan | null;
  runStartedAt?: string;
}) {
  const waiting = phase === 'waiting';
  const now = useCoarseNow(!waiting);
  const started = runStartedAt ? Date.parse(runStartedAt) : NaN;
  const elapsed =
    !waiting && Number.isFinite(started)
      ? coarseElapsed(Math.max(0, now - started))
      : null;

  const planLabel = planProgressLabel(plan);

  const phaseLabel =
    phase === 'compacting'
      ? 'Compacting context'
      : waiting
        ? 'Waiting for your answer'
        : 'Working';

  const parts = [elapsed, planLabel].filter(
    (part): part is string => Boolean(part),
  );

  return (
    <div
      className="type-ui flex h-8 w-full min-w-0 items-center gap-2 rounded-lg border border-border/60 bg-card px-3 text-left text-muted-foreground"
      role="status"
      aria-live="polite"
    >
      {waiting ? (
        <span className="size-1.5 shrink-0 rounded-full bg-primary" />
      ) : (
        <Loader2 className="live-spinner size-3.5 shrink-0 animate-spin" />
      )}
      <span className={cn('shrink-0', waiting && 'text-foreground')}>
        {phaseLabel}
      </span>
      {parts.length > 0 ? (
        <span className="type-caption min-w-0 flex-1 truncate tabular-nums text-subtle-foreground">
          {parts.join(' · ')}
        </span>
      ) : (
        <span className="flex-1" />
      )}
    </div>
  );
}
