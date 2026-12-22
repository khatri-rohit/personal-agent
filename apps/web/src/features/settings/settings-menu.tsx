'use client';

/** The settings menu in the sidebar's footer: theme, reading, voice, alerts, and the way into the dialog. */
import { useEffect, useState } from 'react';
import {
  Activity,
  Bell,
  Headphones,
  Mic,
  Monitor,
  Moon,
  Palette,
  Settings,
  Sun,
  Type,
  UserRound,
  Volume2,
} from 'lucide-react';
import {
  TEXT_SIZES,
  setDiagnostics,
  setTextSize,
  useDiagnostics,
  useTextSize,
  type TextSize,
} from '@/lib/reading-prefs';
import { useTheme } from '@/components/shell/theme-provider';
import { useLocalFeatures } from '@/lib/local-features';
import { toastError } from '@/hooks/use-toast';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import type { ThemePreference } from '@/components/shell/theme-presets';
import { cn } from '@/lib/utils';
import {
  enableBrowserNotifications,
  previewAlertSound,
  readNotifyPref,
  readSoundPref,
  writeNotifyPref,
  writeSoundPref,
} from '@/features/conversation/run-alerts';
import {
  setReadAloudPref,
  setVoiceInputPref,
  useReadAloudPref,
  useVoiceInputPref,
} from '@/lib/voice-prefs';
import { SettingsDialog } from './settings-dialog';

export function SidebarSettings({
  collapsed = false,
}: {
  collapsed?: boolean;
}) {
  const { preference, setPreference } = useTheme();
  const textSize = useTextSize();
  const diagnostics = useDiagnostics();
  const voiceInputOn = useVoiceInputPref();
  const readAloudOn = useReadAloudPref();
  const features = useLocalFeatures();
  const [profileOpen, setProfileOpen] = useState(false);
  const [soundOn, setSoundOn] = useState(true);
  const [notifyOn, setNotifyOn] = useState(false);

  useEffect(() => {
    setSoundOn(readSoundPref());
    const notify = readNotifyPref();
    if (
      notify &&
      typeof Notification !== 'undefined' &&
      Notification.permission !== 'granted'
    ) {
      writeNotifyPref(false);
      setNotifyOn(false);
      return;
    }
    setNotifyOn(notify);
  }, []);

  const menuButton = (
    <Button
      type="button"
      variant="ghost"
      aria-label={collapsed ? 'Settings' : undefined}
      className={cn(
        'type-ui font-normal text-muted-foreground hover:bg-accent/55 hover:text-foreground',
        collapsed
          ? 'size-9 shrink-0 justify-center rounded-md px-0'
          : 'h-8 w-full justify-start gap-2 rounded-md px-2.5',
      )}
    >
      <Settings className="size-4 shrink-0 opacity-80" strokeWidth={2} />
      {!collapsed ? <span>Settings</span> : null}
    </Button>
  );

  return (
    <>
      <DropdownMenu>
        {collapsed ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <DropdownMenuTrigger asChild>{menuButton}</DropdownMenuTrigger>
            </TooltipTrigger>
            <TooltipContent side="right">Settings</TooltipContent>
          </Tooltip>
        ) : (
          <DropdownMenuTrigger asChild>{menuButton}</DropdownMenuTrigger>
        )}
        <DropdownMenuContent
          align="start"
          side={collapsed ? 'right' : 'top'}
          sideOffset={collapsed ? 8 : 6}
          collisionPadding={12}
          className="w-64"
        >
          <DropdownMenuLabel>Preferences</DropdownMenuLabel>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            className="gap-2"
            onSelect={() => {
              setTimeout(() => setProfileOpen(true), 0);
            }}
          >
            <UserRound className="size-4 opacity-80" />
            Profile
          </DropdownMenuItem>
          <DropdownMenuSub>
            <DropdownMenuSubTrigger className="gap-2">
              <Palette className="size-4 opacity-80" />
              Theme
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent
              sideOffset={8}
              className="max-h-[min(70vh,24rem)] w-64 overflow-y-auto"
            >
              <DropdownMenuLabel className="text-xs text-muted-foreground">
                Appearance
              </DropdownMenuLabel>
              <DropdownMenuRadioGroup
                value={preference}
                onValueChange={(value) =>
                  setPreference(value as ThemePreference)
                }
              >
                {(
                  [
                    {
                      value: 'light',
                      label: 'Light',
                      icon: Sun,
                      hint: 'Warm paper, ink text',
                    },
                    {
                      value: 'dark',
                      label: 'Dark',
                      icon: Moon,
                      hint: 'Charcoal, steel chrome',
                    },
                    {
                      value: 'system',
                      label: 'System',
                      icon: Monitor,
                      hint: 'Follow your device setting',
                    },
                  ] as const
                ).map((option) => (
                  <DropdownMenuRadioItem
                    key={option.value}
                    value={option.value}
                    className="items-start gap-2.5 py-2"
                  >
                    <option.icon className="mt-0.5 size-4 shrink-0 opacity-80" />
                    <span className="flex min-w-0 flex-col gap-0.5">
                      <span className="flex items-center gap-1.5 leading-none">
                        {option.label}
                      </span>
                      <span className="type-caption leading-snug text-muted-foreground">
                        {option.hint}
                      </span>
                    </span>
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
          <DropdownMenuSub>
            <DropdownMenuSubTrigger className="gap-2">
              <Type className="size-4 opacity-80" />
              Text size
            </DropdownMenuSubTrigger>
            <DropdownMenuSubContent sideOffset={8} className="w-64">
              <DropdownMenuRadioGroup
                value={textSize}
                onValueChange={(value) => setTextSize(value as TextSize)}
              >
                {TEXT_SIZES.map((option) => (
                  <DropdownMenuRadioItem
                    key={option.value}
                    value={option.value}
                    className="items-start gap-2.5 py-2"
                  >
                    <span className="flex min-w-0 flex-col gap-0.5">
                      <span className="leading-none">{option.label}</span>
                      <span className="type-caption leading-snug text-muted-foreground">
                        {option.hint}
                      </span>
                    </span>
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
          <DropdownMenuCheckboxItem
            checked={diagnostics}
            className="items-start gap-2 py-2 whitespace-normal"
            onCheckedChange={(checked) => setDiagnostics(checked === true)}
          >
            <Activity className="mt-0.5 size-4 shrink-0 opacity-80" />
            <span className="leading-snug">
              Show run diagnostics (seq, tokens, timings, System 1)
            </span>
          </DropdownMenuCheckboxItem>
          {features.dictation !== 'off' || features.listen ? (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuLabel className="text-xs text-muted-foreground">
                Voice add-ons
              </DropdownMenuLabel>
            </>
          ) : null}
          {features.dictation !== 'off' ? (
            <DropdownMenuCheckboxItem
              checked={voiceInputOn}
              className="items-start gap-2 py-2 whitespace-normal"
              onCheckedChange={(checked) => setVoiceInputPref(checked === true)}
            >
              <Mic className="mt-0.5 size-4 shrink-0 opacity-80" />
              <span className="flex min-w-0 flex-col gap-0.5">
                <span className="leading-snug">Voice input</span>
                <span className="type-caption leading-snug text-muted-foreground">
                  Mic button and Alt+A dictation in the composer
                </span>
              </span>
            </DropdownMenuCheckboxItem>
          ) : null}
          {features.listen ? (
            <DropdownMenuCheckboxItem
              checked={readAloudOn}
              className="items-start gap-2 py-2 whitespace-normal"
              onCheckedChange={(checked) => setReadAloudPref(checked === true)}
            >
              <Headphones className="mt-0.5 size-4 shrink-0 opacity-80" />
              <span className="flex min-w-0 flex-col gap-0.5">
                <span className="leading-snug">Read replies aloud</span>
                <span className="type-caption leading-snug text-muted-foreground">
                  Listen button next to Copy on agent replies
                </span>
              </span>
            </DropdownMenuCheckboxItem>
          ) : null}
          <DropdownMenuSeparator />
          <DropdownMenuCheckboxItem
            checked={soundOn}
            className="items-start gap-2 py-2 whitespace-normal"
            onCheckedChange={(checked) => {
              const on = checked === true;
              writeSoundPref(on);
              setSoundOn(on);
              if (on) previewAlertSound();
            }}
          >
            <Volume2 className="mt-0.5 size-4 shrink-0 opacity-80" />
            <span className="leading-snug">
              Play sound when agent needs you or finishes
            </span>
          </DropdownMenuCheckboxItem>
          <DropdownMenuCheckboxItem
            checked={notifyOn}
            className="items-start gap-2 py-2 whitespace-normal"
            onCheckedChange={(checked) => {
              if (checked !== true) {
                writeNotifyPref(false);
                setNotifyOn(false);
                return;
              }
              void enableBrowserNotifications().then((granted) => {
                setNotifyOn(granted);
                if (!granted) {
                  toastError(
                    'Enable notifications for this site in the browser settings.',
                    'Notifications blocked',
                  );
                }
              });
            }}
          >
            <Bell className="mt-0.5 size-4 shrink-0 opacity-80" />
            <span className="leading-snug">
              Browser notifications when tab is in background
            </span>
          </DropdownMenuCheckboxItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <SettingsDialog open={profileOpen} onOpenChange={setProfileOpen} />
    </>
  );
}
