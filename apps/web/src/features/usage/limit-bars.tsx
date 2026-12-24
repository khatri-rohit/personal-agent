import { cn } from '@/lib/utils';
import { leftText, resetText, type AccountLimit } from './account-limits';

/** One bar per limit: how much is used, how much is left, and when it starts again. */
export function LimitBars({ limits }: { limits: AccountLimit[] }) {
  return (
    <ul className="flex flex-col gap-2.5">
      {limits.map((limit) => (
        <li key={limit.name} className="flex flex-col gap-1">
          <div className="type-caption flex justify-between gap-3 tabular-nums">
            <span className="text-foreground">{limit.name}</span>
            <span className="text-muted-foreground">{[leftText(limit), resetText(limit)].filter(Boolean).join(', ')}</span>
          </div>
          <div
            role="meter"
            aria-label={`${limit.name} used`}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(limit.usedPercent)}
            className="h-1.5 overflow-hidden rounded-full bg-muted"
          >
            <div
              className={cn(
                'h-full rounded-full',
                limit.usedPercent >= 92 ? 'bg-destructive' : limit.usedPercent >= 75 ? 'bg-[var(--warning)]' : 'bg-foreground/60',
              )}
              style={{ width: `${limit.usedPercent}%` }}
            />
          </div>
        </li>
      ))}
    </ul>
  );
}
