/** The way into the Settings window, in the sidebar's footer. */
import { Settings } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';
import { useSuggestions } from './memory-suggestions';
import { openSettings } from './open-settings';
import { SettingsWindow } from './settings-window';

export function SidebarSettings({ collapsed = false }: { collapsed?: boolean }) {
  const waiting = useSuggestions().length > 0;
  const label = waiting ? 'Settings, memory suggestions are waiting' : 'Settings';
  const button = (
    <Button
      type="button"
      variant="ghost"
      aria-label={label}
      onClick={() => openSettings('general')}
      className={cn(
        'type-ui font-normal text-muted-foreground hover:bg-accent/55 hover:text-foreground',
        collapsed ? 'size-9 shrink-0 justify-center rounded-md px-0' : 'h-8 w-full justify-start gap-2 rounded-md px-2.5',
      )}
    >
      <span className="relative">
        <Settings className="size-4 shrink-0 opacity-80" strokeWidth={2} />
        {waiting ? <span className="absolute -top-0.5 -right-0.5 size-1.5 rounded-full bg-[var(--warning)]" aria-hidden /> : null}
      </span>
      {collapsed ? null : <span>Settings</span>}
    </Button>
  );
  return (
    <>
      {collapsed ? (
        <Tooltip>
          <TooltipTrigger asChild>{button}</TooltipTrigger>
          <TooltipContent side="right">{label}</TooltipContent>
        </Tooltip>
      ) : (
        button
      )}
      <SettingsWindow />
    </>
  );
}
