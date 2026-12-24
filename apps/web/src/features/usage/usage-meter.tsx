'use client';

import { PROVIDER_NAMES, type ProviderId } from '@agent/agent-models';

import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { openSettings } from '@/features/settings/open-settings';
import { cn } from '@/lib/utils';
import { leftText } from './account-limits';
import { LimitBars } from './limit-bars';
import { useAccountLimits } from './use-account-limits';

const SIZE = 20;
const STROKE = 2;
const RADIUS = (SIZE - STROKE) / 2;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;
/** Below this there is nothing to act on, and the message box stays quiet. */
const SHOWN_FROM_PERCENT = 50;

/** A ring for the tightest limit of the chat's account, once half of it is used. */
export function UsageMeter({ provider }: { provider: ProviderId }) {
  const limits = useAccountLimits(provider);
  const used = Math.max(0, ...limits.map((limit) => limit.usedPercent));
  if (used < SHOWN_FROM_PERCENT) return null;
  const label = limits.map((limit) => `${limit.name}: ${leftText(limit)}`).join(', ');
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="inline-flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none"
          aria-label={label}
          title={label}
        >
          <svg width={SIZE} height={SIZE} viewBox={`0 0 ${SIZE} ${SIZE}`} className="-rotate-90" aria-hidden>
            <circle cx={SIZE / 2} cy={SIZE / 2} r={RADIUS} fill="none" className="stroke-muted-foreground/25" strokeWidth={STROKE} />
            <circle
              cx={SIZE / 2}
              cy={SIZE / 2}
              r={RADIUS}
              fill="none"
              className={cn(
                'transition-[stroke-dashoffset] duration-500 ease-out',
                used >= 92 ? 'stroke-destructive' : used >= 75 ? 'stroke-[var(--warning)]' : 'stroke-foreground/70',
              )}
              strokeWidth={STROKE}
              strokeDasharray={CIRCUMFERENCE}
              strokeDashoffset={CIRCUMFERENCE * (1 - used / 100)}
              strokeLinecap="round"
            />
          </svg>
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" side="top" className="flex w-72 flex-col gap-3 p-3">
        <p className="type-caption font-medium text-foreground">{PROVIDER_NAMES[provider]}</p>
        <LimitBars limits={limits} />
        <Button type="button" size="sm" variant="ghost" className="h-7 self-start px-2 text-xs" onClick={() => openSettings('usage')}>
          All usage
        </Button>
      </PopoverContent>
    </Popover>
  );
}
