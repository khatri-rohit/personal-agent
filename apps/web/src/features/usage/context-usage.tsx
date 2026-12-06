'use client';

import { useState } from 'react';
import { ChevronDown, ChevronRight, Gauge } from 'lucide-react';
import { cn, formatCount } from '@/lib/utils';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import type {
  ContextReportLayer,
  ContextWindowSource,
} from '@agent/agent-models';
import { compactionMarks, hardCapTokens } from '@agent/agent-models';
import type { ContextMeterSource } from '@/features/usage/use-context-meter';

const BUCKETS: {
  id: string;
  label: string;
  layerIds: readonly string[];
  barClass: string;
}[] = [
  {
    id: 'system',
    label: 'System',
    layerIds: ['system'],
    barClass: 'bg-foreground/80',
  },
  {
    id: 'tools',
    label: 'Tools',
    layerIds: ['tools'],
    barClass: 'bg-foreground/55',
  },
  {
    id: 'rules',
    label: 'Rules & memory',
    layerIds: [
      'skills_catalog',
      'skills_bodies',
      'memory',
      'rules',
      'plan',
      'mentions',
      'brief',
      'record',
      'last_run',
      'situation',
    ],
    barClass: 'bg-foreground/35',
  },
  {
    id: 'conversation',
    label: 'Conversation',
    layerIds: ['conversation', 'skills_loaded'],
    barClass: 'bg-foreground',
  },
];

function tokensFor(
  layers: ContextReportLayer[],
  ids: readonly string[],
): number {
  const idSet = new Set(ids);
  return layers.reduce(
    (sum, layer) => (idSet.has(layer.id) ? sum + layer.tokens : sum),
    0,
  );
}

export function ContextUsage({
  used,
  limit,
  source,
  approximate,
  layers = [],
  reserve = 0,
  windowSource,
  runPromptTokens,
  runPromptCap,
  runUsageEstimated,
}: {
  used: number;
  limit: number | null;
  source: ContextMeterSource;
  approximate: boolean;
  layers?: ContextReportLayer[];
  reserve?: number;
  windowSource?: ContextWindowSource;
  /** Prompt tokens billed so far this run: every call re-sends the context. */
  runPromptTokens?: number;
  runPromptCap?: number;
  runUsageEstimated?: boolean;
}) {
  const [open, setOpen] = useState(false);

  if (limit == null || limit <= 0) {
    return (
      <div className="flex h-8 min-w-0 w-full items-center gap-2.5 rounded-md px-1.5 text-foreground">
        <Gauge className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        <span>Context</span>
        <span className="ml-auto tabular-nums text-muted-foreground">—</span>
      </div>
    );
  }

  const ratio = Math.min(1, Math.max(0, used / limit));
  const percent = Math.round(ratio * 100);
  const usedLabel = formatCount(used);
  const limitLabel = formatCount(limit);
  const showTilde = source === 'estimate' || approximate;
  const defaultWindow = windowSource === 'fallback';
  const free = Math.max(0, limit - used - reserve);
  // The same marks the backend compacts by, so the bar shows where the
  // harness will actually act — not a fixed percent of the bar.
  const marks = compactionMarks({
    windowTokens: limit,
    outputReserveTokens: reserve,
  });
  const triggerRatio = Math.min(1, marks.at / limit);
  const hardCapRatio = Math.min(
    1,
    hardCapTokens({ windowTokens: limit, outputReserveTokens: reserve }) /
      limit,
  );

  const meterLabel = `${showTilde ? 'About ' : ''}${percent}% context used, ${usedLabel} of ${limitLabel} tokens, ${source}${defaultWindow ? ', default window' : ''}${windowSource === 'served' ? ', limited by local Ollama' : ''}`;
  const percentClass =
    ratio >= 0.92
      ? 'text-destructive'
      : ratio >= 0.75
        ? 'text-[var(--warning)]'
        : 'text-foreground';
  const dotClass =
    ratio >= 0.92
      ? 'bg-destructive'
      : ratio >= 0.75
        ? 'bg-[var(--warning)]'
        : 'bg-primary';
  const ExpandIcon = open ? ChevronDown : ChevronRight;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          role="meter"
          aria-label={meterLabel}
          aria-expanded={open}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent}
          className="flex h-8 min-w-0 w-full items-center gap-2.5 rounded-md px-1.5 text-left text-foreground hover:bg-accent/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
        >
          <Gauge
            className="size-4 shrink-0 text-muted-foreground"
            aria-hidden
          />
          <span>Context</span>
          <ExpandIcon
            className="size-3.5 shrink-0 text-muted-foreground"
            aria-hidden
          />
          <span
            className={cn(
              'ml-auto inline-flex items-center gap-1.5 tabular-nums',
              percentClass,
            )}
          >
            {showTilde ? '~' : ''}
            {percent}%
            <span
              className={cn('size-1.5 rounded-full', dotClass)}
              aria-hidden
            />
          </span>
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" side="bottom" className="w-64 p-2.5">
        <p className="type-caption mb-2 font-medium text-muted-foreground">
          Context
        </p>
        {ratio >= 0.92 ? (
          <p className="type-caption mb-2 rounded-md bg-[var(--warning)]/10 px-2 py-1 text-[var(--warning)]">
            Context nearly full — the next run may compact or trim history.
          </p>
        ) : null}
        <div
          className="relative mb-2 flex h-1.5 overflow-hidden rounded-full bg-muted"
          aria-hidden
        >
          {BUCKETS.map((bucket) => {
            const tokens = tokensFor(layers, bucket.layerIds);
            if (tokens <= 0) return null;
            return (
              <div
                key={bucket.id}
                className={bucket.barClass}
                style={{ width: `${(tokens / limit) * 100}%` }}
              />
            );
          })}
          {reserve > 0 ? (
            <div
              className="bg-muted-foreground/25"
              style={{ width: `${(reserve / limit) * 100}%` }}
            />
          ) : null}
          {/* Where the harness acts: compaction trigger, then the hard cap
              that forces a mid-run compaction. */}
          <span
            className="absolute inset-y-0 w-px bg-[var(--warning)]"
            style={{ left: `${triggerRatio * 100}%` }}
          />
          <span
            className="absolute inset-y-0 w-px bg-destructive"
            style={{ left: `${hardCapRatio * 100}%` }}
          />
        </div>
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
          <dt className="text-muted-foreground">Used</dt>
          <dd className="text-right font-medium tabular-nums">
            {showTilde ? '~' : ''}
            {usedLabel}
          </dd>
          {BUCKETS.map((bucket) => {
            const tokens = tokensFor(layers, bucket.layerIds);
            if (tokens <= 0) return null;
            const kids = layers.filter(
              (layer) => bucket.layerIds.includes(layer.id) && layer.tokens > 0,
            );
            return (
              <div key={bucket.id} className="contents">
                <dt className="text-muted-foreground">{bucket.label}</dt>
                <dd className="text-right tabular-nums">
                  {formatCount(tokens)}
                </dd>
                {kids.length > 1
                  ? kids.map((layer) => (
                      <div key={layer.id} className="contents">
                        <dt className="pl-2 text-muted-foreground">
                          {layer.label}
                        </dt>
                        <dd className="text-right tabular-nums text-muted-foreground">
                          {formatCount(layer.tokens)}
                        </dd>
                      </div>
                    ))
                  : null}
              </div>
            );
          })}
          {reserve > 0 ? (
            <>
              <dt className="text-muted-foreground">Reserve</dt>
              <dd className="text-right tabular-nums">
                {formatCount(reserve)}
              </dd>
            </>
          ) : null}
          <dt className="text-muted-foreground">Free</dt>
          <dd className="text-right tabular-nums">{formatCount(free)}</dd>
          <dt className="text-muted-foreground">Limit</dt>
          <dd className="text-right font-medium tabular-nums">{limitLabel}</dd>
          <dt className="text-muted-foreground">Compacts at</dt>
          <dd className="text-right tabular-nums">
            ~{formatCount(Math.round(marks.at))}
          </dd>
          <dt className="text-muted-foreground">Hard cap</dt>
          <dd className="text-right tabular-nums">
            {formatCount(Math.round(hardCapRatio * limit))}
          </dd>
          {runPromptTokens !== undefined ? (
            <>
              <dt className="text-muted-foreground">Run spend</dt>
              <dd className="text-right tabular-nums">
                {runUsageEstimated ? '~' : ''}
                {formatCount(runPromptTokens)}
                {runPromptCap ? ` of ${formatCount(runPromptCap)}` : ''}
              </dd>
            </>
          ) : null}
        </dl>
        {defaultWindow ? (
          <p className="type-caption mt-2 text-muted-foreground">
            Using the 260K fallback window: the model's size is unavailable
          </p>
        ) : null}
        {windowSource === 'served' ? (
          <p className="type-caption mt-2 text-muted-foreground">
            Limited to the context local Ollama loaded this model with. Raise
            OLLAMA_CONTEXT_LENGTH on the daemon for more.
          </p>
        ) : null}
        <p className="type-caption mt-2 text-muted-foreground tabular-nums">
          {showTilde ? '~' : ''}
          {percent}% of window
        </p>
      </PopoverContent>
    </Popover>
  );
}
