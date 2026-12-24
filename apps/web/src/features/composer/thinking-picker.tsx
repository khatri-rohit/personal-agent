'use client';

import { Brain, ChevronDown } from 'lucide-react';
import {
  SYSTEM1_AUTO_THINKING,
  type ThinkingConfig,
  type ThinkingValue,
} from '@agent/agent-models';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Kbd } from '@/components/ui/kbd';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';

/** The model's own level, when its provider does not say which one that is. */
const MODEL_DEFAULT = 'model-default';

function thinkingKey(value: ThinkingValue | undefined): string {
  if (value === undefined) return MODEL_DEFAULT;
  if (value === false) return 'off';
  if (value === true) return 'on';
  return String(value);
}

function thinkingFromKey(
  key: string,
  values: ThinkingValue[],
): ThinkingValue | undefined {
  if (key === MODEL_DEFAULT) return undefined;
  if (key === 'off') return false;
  if (key === 'on') return true;
  const match = values.find((v) => typeof v === 'string' && v === key);
  return match ?? key;
}

function thinkingLabel(value: ThinkingValue | undefined): string {
  if (value === undefined) return 'Model default';
  if (value === false) return 'Off';
  if (value === true) return 'On';
  if (value === SYSTEM1_AUTO_THINKING) return 'Auto';
  const text = String(value);
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export function ThinkingPicker({
  thinking,
  value,
  onChange,
  disabled,
  autoAvailable = false,
  open: openExternal,
  onOpenChange,
}: {
  thinking: ThinkingConfig;
  value: ThinkingValue | undefined;
  /** Undefined: whatever the model does by itself. */
  onChange: (value: ThinkingValue | undefined) => void;
  disabled?: boolean;
  /** System 1 can pick a level per step from this model's own levels. */
  autoAvailable?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}) {
  if (!thinking.supported || thinking.values.length === 0) return null;

  const selected = value ?? thinking.default ?? undefined;
  const selectedKey = thinkingKey(selected);
  const isBoolean = thinking.mode === 'boolean';

  return (
    <DropdownMenu
      open={openExternal}
      onOpenChange={onOpenChange}
    >
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={disabled}
              className="h-7 max-w-34 gap-1 px-2 text-xs font-normal text-muted-foreground hover:text-foreground"
              aria-label={`Thinking: ${thinkingLabel(selected)}`}
            >
              <Brain className="size-3.5 shrink-0 opacity-80" aria-hidden />
              <span className="truncate">{thinkingLabel(selected)}</span>
              <ChevronDown className="size-3.5 shrink-0 opacity-70" />
            </Button>
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent>
          <span className="flex items-center gap-1.5">
            {isBoolean ? 'Thinking' : 'Effort'} — pick a level
            <Kbd>Ctrl</Kbd>
            <Kbd>.</Kbd>
          </span>
        </TooltipContent>
      </Tooltip>
      <DropdownMenuContent align="start" className="w-40">
        <DropdownMenuLabel className="text-xs text-muted-foreground">
          {isBoolean ? 'Thinking' : 'Effort'}
        </DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuRadioGroup
          value={selectedKey}
          onValueChange={(key) =>
            onChange(
              autoAvailable && key === SYSTEM1_AUTO_THINKING
                ? SYSTEM1_AUTO_THINKING
                : thinkingFromKey(key, thinking.values),
            )
          }
        >
          {autoAvailable ? (
            <DropdownMenuRadioItem
              value={SYSTEM1_AUTO_THINKING}
              title="System 1 picks a level for each step from this model's levels"
            >
              Auto
            </DropdownMenuRadioItem>
          ) : null}
          {thinking.default === null ? (
            <DropdownMenuRadioItem value={MODEL_DEFAULT}>
              {thinkingLabel(undefined)}
            </DropdownMenuRadioItem>
          ) : null}
          {thinking.values.map((option) => {
            const key = thinkingKey(option);
            return (
              <DropdownMenuRadioItem key={key} value={key}>
                {thinkingLabel(option)}
              </DropdownMenuRadioItem>
            );
          })}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
