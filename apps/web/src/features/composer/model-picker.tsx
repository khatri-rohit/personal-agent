'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { Brain, Check, ChevronDown, ImageIcon, Search } from 'lucide-react';
import { PROVIDER_NAMES, type ListedModel, type ProviderId } from '@agent/agent-models';

import { refreshModels, useModelList } from '@/features/models/providers';
import { Button } from '@/components/ui/button';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import { Kbd } from '@/components/ui/kbd';
import { Spinner } from '@/components/ui/spinner';
import { cn, formatCount } from '@/lib/utils';

function formatModelSize(bytes: number): string {
  const gib = bytes / 1024 ** 3;
  if (gib >= 1) return `${gib.toFixed(1)} GB on disk`;
  return `${Math.max(1, Math.round(bytes / 1024 ** 2))} MB on disk`;
}

function formatContext(tokens: number): string {
  return tokens >= 1_000_000
    ? `${Number((tokens / 1_000_000).toFixed(1))}M`
    : `${Math.round(tokens / 1_000)}K`;
}

/** What to know before picking it, or null. */
function modelHint(model: ListedModel, provider: ProviderId): string | null {
  const hints = [
    model.price ? `$${model.price.input} in, $${model.price.output} out per 1M tokens` : null,
    model.mayTrain ? 'May train on your data' : null,
    model.keepsData ? 'Keeps your data for a time' : null,
    provider === 'local' && model.runsIn === 'cloud' ? "Runs in Ollama's cloud" : null,
    model.runsIn === 'local' && model.size ? formatModelSize(model.size) : null,
    model.capabilities && !model.capabilities.includes('tools') ? 'Cannot use tools' : null,
  ].filter((hint) => hint !== null);
  return hints.length > 0 ? hints.join(' · ') : null;
}

export function ModelPicker({
  value,
  onChange,
  disabled,
  provider,
  open: openExternal,
  onOpenChange,
}: {
  value: string;
  onChange: (modelId: string) => void;
  disabled?: boolean;
  provider: ProviderId;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  const [openInternal, setOpenInternal] = useState(false);
  const open = openExternal ?? openInternal;
  const setOpen = onOpenChange ?? setOpenInternal;
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);

  const list = useModelList(provider);
  const label = value || (list.loading && !list.loaded ? 'Loading models…' : 'Select a model');

  const filteredModels = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return list.models.filter((m) => m.id.toLowerCase().includes(needle));
  }, [list.models, query]);

  useEffect(() => {
    if (open) void refreshModels(provider);
  }, [open, provider]);

  const clampedIndex = Math.min(activeIndex, Math.max(0, filteredModels.length - 1));

  // Scroll the active option into view after the index update commits, so
  // rAF does not capture the previous clampedIndex. With aria-activedescendant
  // the browser does not scroll automatically.
  useEffect(() => {
    if (!open) return;
    const list = listRef.current;
    if (!list) return;
    const item = list.children[clampedIndex] as HTMLElement | undefined;
    item?.scrollIntoView({ block: 'nearest' });
  }, [clampedIndex, open]);

  const handleSearchKeyDown = (e: React.KeyboardEvent) => {
    if (filteredModels.length === 0) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex((i) => Math.min(i + 1, filteredModels.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex((i) => Math.max(i - 1, 0));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const selected = filteredModels[clampedIndex];
      if (selected) {
        onChange(selected.id);
        setOpen(false);
        setQuery('');
      }
    } else if (e.key === 'Escape') {
      setOpen(false);
      setQuery('');
    }
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger asChild>
          <PopoverTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={disabled}
              className="h-7 max-w-48 gap-1 rounded-full bg-muted/45 px-2.5 text-xs font-normal text-muted-foreground ring-1 ring-border/35 hover:bg-muted/70 hover:text-foreground"
              aria-label={`Model: ${label}`}
            >
              <span className="truncate">{label}</span>
              <ChevronDown className="size-3.5 shrink-0 opacity-70" />
            </Button>
          </PopoverTrigger>
        </TooltipTrigger>
        <TooltipContent>
          <span className="flex items-center gap-1.5">
            Switch model
            <Kbd>Ctrl</Kbd>
            <Kbd>/</Kbd>
          </span>
        </TooltipContent>
      </Tooltip>
      <PopoverContent
        align="start"
        side="top"
        sideOffset={6}
        className="flex max-h-[min(24rem,70vh)] w-80 flex-col overflow-hidden p-0 bg-card shadow-lg"
      >
        <div className="flex shrink-0 items-center gap-2 border-b border-border/40 px-2.5 py-2">
          <Search
            className="size-3.5 shrink-0 text-subtle-foreground"
            aria-hidden
          />
          <input
            type="text"
            value={query}
            autoFocus
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveIndex(0);
            }}
            onKeyDown={handleSearchKeyDown}
            placeholder="Search models…"
            className="h-5 w-full bg-transparent text-xs text-foreground outline-none placeholder:text-subtle-foreground"
            aria-label="Search models"
            aria-activedescendant={
              filteredModels.length > 0
                ? `model-option-${filteredModels[clampedIndex]?.id}`
                : undefined
            }
            role="combobox"
            aria-expanded={open}
            aria-controls="model-list"
          />
        </div>
        <div
          ref={listRef}
          id="model-list"
          role="listbox"
          className="min-h-0 flex-1 overflow-y-auto py-0.5"
        >
          {list.error ? (
            <div className="flex flex-col items-center gap-2 px-2.5 py-4 text-center text-xs text-muted-foreground">
              <p role="alert">{list.error}</p>
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="h-7 text-xs"
                disabled={list.loading}
                onClick={() => void refreshModels(provider)}
              >
                {list.loading ? 'Trying…' : 'Retry'}
              </Button>
            </div>
          ) : filteredModels.length === 0 ? (
            <p className="flex items-center justify-center gap-2 px-2.5 py-4 text-center text-xs text-muted-foreground">
              {!list.loaded ? <Spinner /> : null}
              {!list.loaded
                ? `Loading models from ${PROVIDER_NAMES[provider]}…`
                : list.models.length === 0 && provider === 'local'
                  ? 'No models installed. Get one with: ollama pull <model>'
                  : 'No models found'}
            </p>
          ) : (
            filteredModels.map((m, index) => (
              <button
                key={m.id}
                id={`model-option-${m.id}`}
                role="option"
                aria-selected={index === clampedIndex}
                type="button"
                className={cn(
                  'flex w-full items-center justify-between gap-3 rounded-md px-2 py-1.5 text-left text-sm outline-none hover:bg-accent hover:text-accent-foreground focus-visible:bg-accent',
                  m.id === value && 'bg-accent/60',
                  index === clampedIndex &&
                    'bg-accent ring-1 ring-inset ring-accent-foreground/20',
                )}
                onClick={() => {
                  onChange(m.id);
                  setOpen(false);
                  setQuery('');
                }}
              >
                <span className="flex min-w-0 flex-1 items-start gap-2">
                  <Check
                    className={cn(
                      'mt-0.5 size-3.5 shrink-0',
                      m.id === value ? 'opacity-100' : 'opacity-0',
                    )}
                    aria-hidden
                  />
                  <span className="min-w-0">
                    <span className="block truncate font-medium leading-tight">
                      {m.id}
                    </span>
                    {modelHint(m, provider) ? (
                      <span className="type-caption block truncate text-muted-foreground">
                        {modelHint(m, provider)}
                      </span>
                    ) : null}
                  </span>
                </span>
                <span className="flex shrink-0 items-center gap-1.5">
                  {m.contextLength != null ? (
                    <span
                      className="type-caption font-medium tabular-nums text-muted-foreground"
                      title={`${formatCount(m.contextLength)} token context`}
                    >
                      {formatContext(m.contextLength)}
                    </span>
                  ) : null}
                  {m.capabilities?.includes('thinking') ? (
                    <Brain
                      className="size-3.5 text-muted-foreground"
                      aria-label="Supports thinking"
                    />
                  ) : null}
                  {m.capabilities?.includes('vision') ? (
                    <ImageIcon
                      className="size-3.5 text-muted-foreground"
                      aria-label="Supports image input"
                    />
                  ) : null}
                </span>
              </button>
            ))
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
