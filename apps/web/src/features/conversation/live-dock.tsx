'use client';

/**
 * Composer-adjacent pause. Live run status (orb, verb, elapsed, plan)
 * sits on the live cursor in the turn, not here.
 */
export function LiveDock() {
  return (
    <div className="relative z-10 px-4 pt-2 sm:px-6">
      <div className="reading-text-width">
        <div
          className="type-ui flex h-8 w-full min-w-0 items-center gap-2 rounded-lg border border-border/60 bg-card px-3 text-left text-muted-foreground"
          role="status"
          aria-live="polite"
        >
          <span className="size-1.5 shrink-0 rounded-full bg-[var(--status-ok)]" />
          <span className="shrink-0 text-foreground">
            Waiting for your answer
          </span>
        </div>
      </div>
    </div>
  );
}
