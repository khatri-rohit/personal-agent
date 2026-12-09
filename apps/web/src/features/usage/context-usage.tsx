'use client';

import { useState } from 'react';
import { ChevronDown, ChevronRight, Gauge } from 'lucide-react';
import { cn, formatCount } from '@/lib/utils';
import {
  DEFAULT_CONTEXT_WINDOW_TOKENS,
  type ContextReportLayer,
  type ContextWindowSource,
} from '@agent/agent-models';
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

/**
 * Session occupancy. Collapsed: a percent. Expanded: what is in the window,
 * how much is free, and the limit.
 */
export function ContextUsage({
  used,
  limit,
  source,
  approximate,
  layers = [],
  windowSource,
}: {
  used: number;
  limit: number | null;
  source: ContextMeterSource;
  approximate: boolean;
  layers?: ContextReportLayer[];
  windowSource?: ContextWindowSource;
}) {
  const [open, setOpen] = useState(false);

  const windowTokens =
    limit != null && limit > 0 ? limit : DEFAULT_CONTEXT_WINDOW_TOKENS;
  const ratio = Math.min(1, Math.max(0, used / windowTokens));
  const percent = Math.round(ratio * 100);
  const usedLabel = formatCount(used);
  const limitLabel = formatCount(windowTokens);
  const showTilde = source === 'estimate' || approximate;
  const defaultWindow =
    windowSource === 'fallback' || limit == null || limit <= 0;
  const free = Math.max(0, windowTokens - used);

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
        : 'bg-foreground';
  const ExpandIcon = open ? ChevronDown : ChevronRight;

  return (
    <div>
      <button
        type="button"
        role="meter"
        aria-label={meterLabel}
        aria-expanded={open}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        onClick={() => setOpen((value) => !value)}
        className="flex h-8 min-w-0 w-full items-center gap-2.5 rounded-md px-1.5 text-left text-foreground hover:bg-accent/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
      >
        <Gauge className="size-4 shrink-0 text-muted-foreground" aria-hidden />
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
          <span className={cn('size-1.5 rounded-full', dotClass)} aria-hidden />
        </span>
      </button>
      {open ? (
        <div className="px-1.5 pb-1.5 pt-1">
          {ratio >= 0.92 ? (
            <p className="type-caption mb-2 rounded-md bg-[var(--warning)]/10 px-2 py-1 text-[var(--warning)]">
              Context is nearly full. Older history may be trimmed.
            </p>
          ) : null}
          <div
            className="mb-2 flex h-1.5 overflow-hidden rounded-full bg-muted"
            aria-hidden
          >
            {BUCKETS.map((bucket) => {
              const tokens = tokensFor(layers, bucket.layerIds);
              if (tokens <= 0) return null;
              return (
                <div
                  key={bucket.id}
                  className={bucket.barClass}
                  style={{ width: `${(tokens / windowTokens) * 100}%` }}
                />
              );
            })}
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
              return (
                <div key={bucket.id} className="contents">
                  <dt className="text-muted-foreground">{bucket.label}</dt>
                  <dd className="text-right tabular-nums">
                    {formatCount(tokens)}
                  </dd>
                </div>
              );
            })}
            <dt className="text-muted-foreground">Free</dt>
            <dd className="text-right tabular-nums">{formatCount(free)}</dd>
            <dt className="text-muted-foreground">Limit</dt>
            <dd className="text-right font-medium tabular-nums">
              {limitLabel}
            </dd>
          </dl>
        </div>
      ) : null}
    </div>
  );
}
