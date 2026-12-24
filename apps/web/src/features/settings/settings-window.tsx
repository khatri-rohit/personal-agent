/** The Settings window: its sections on the left, the one chosen on the right. */
import { useState, type ReactNode } from 'react';
import { ChartColumn, NotebookPen, Plug, SlidersHorizontal, UserRound, type LucideIcon } from 'lucide-react';

import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { cn } from '@/lib/utils';
import { GeneralSection } from './general-section';
import { MemorySection } from './memory-section';
import { useSuggestions } from './memory-suggestions';
import { ModelsSection } from './models-section';
import { closeSettings, openSettings, useShownSettings, type SettingsSection } from './open-settings';
import { ProfileSection, useProfileDraft } from './profile-section';
import { SELECT_CLASS } from './setting-parts';
import { UsageSection } from './usage-section';

const SECTIONS: ReadonlyArray<{ id: SettingsSection; label: string; icon: LucideIcon }> = [
  { id: 'general', label: 'General', icon: SlidersHorizontal },
  { id: 'models', label: 'Models and accounts', icon: Plug },
  { id: 'usage', label: 'Usage', icon: ChartColumn },
  { id: 'profile', label: 'Profile', icon: UserRound },
  { id: 'memory', label: 'Memory', icon: NotebookPen },
];

export function SettingsWindow() {
  const settings = useShownSettings();
  const shown = settings?.section ?? null;
  const open = shown !== null;
  const profile = useProfileDraft(open);
  const suggestions = useSuggestions();
  const [askDiscard, setAskDiscard] = useState(false);

  const close = () => {
    setAskDiscard(false);
    closeSettings();
  };
  /** Escape, the X and a click outside only ask, however often: Discard alone throws the text away. */
  const tryClose = () => {
    if (!profile.dirty) return close();
    openSettings('profile');
    setAskDiscard(true);
  };

  const body: Record<SettingsSection, () => ReactNode> = {
    general: () => <GeneralSection />,
    models: () => <ModelsSection />,
    usage: () => <UsageSection />,
    profile: () => <ProfileSection profile={profile} />,
    memory: () => <MemorySection />,
  };
  const current = SECTIONS.find((section) => section.id === shown);
  const badge = (id: SettingsSection) => (id === 'memory' && suggestions.length > 0 ? suggestions.length : null);

  return (
    <Dialog open={open} onOpenChange={(next) => (next ? undefined : tryClose())}>
      {/* Fixed size: another section must never resize the window. */}
      <DialogContent className="h-[min(88vh,44rem)] grid-cols-1 grid-rows-[auto_minmax(0,1fr)] gap-0 overflow-hidden p-0 sm:max-w-4xl sm:grid-cols-[13rem_minmax(0,1fr)] sm:grid-rows-1">
        <nav aria-label="Settings" className="flex flex-col gap-0.5 border-b border-border bg-sidebar p-3 sm:border-r sm:border-b-0">
          <DialogTitle className="px-2 pt-1 pb-3">Settings</DialogTitle>
          <DialogDescription className="sr-only">Settings of this app, your accounts and what the agent knows about you.</DialogDescription>
          <select
            aria-label="Section"
            className={cn(SELECT_CLASS, 'w-full sm:hidden')}
            value={shown ?? 'general'}
            onChange={(event) => openSettings(event.target.value as SettingsSection)}
          >
            {SECTIONS.map(({ id, label }) => (
              <option key={id} value={id}>
                {badge(id) ? `${label} (${badge(id)})` : label}
              </option>
            ))}
          </select>
          {SECTIONS.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              aria-current={shown === id ? 'page' : undefined}
              onClick={() => openSettings(id)}
              className={cn(
                'type-ui hidden items-center gap-2 rounded-md px-2 py-1.5 text-left text-muted-foreground outline-none hover:bg-accent/55 hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 sm:flex',
                shown === id && 'bg-accent font-medium text-foreground',
              )}
            >
              <Icon className="size-4 shrink-0 opacity-80" aria-hidden />
              <span className="min-w-0 flex-1">{label}</span>
              {badge(id) ? <span className="type-caption tabular-nums text-[var(--warning-fg)]">{badge(id)}</span> : null}
            </button>
          ))}
        </nav>
        <div className="flex min-h-0 flex-col">
          <h2 className="shrink-0 px-6 pt-5 pb-3 text-base font-medium">{current?.label}</h2>
          {settings?.why ? (
            <p role="alert" className="type-ui mx-6 mb-3 shrink-0 rounded-md border border-border bg-accent/55 px-3 py-2 text-[var(--warning-fg)]">
              {settings.why}
            </p>
          ) : null}
          <div className="min-h-0 flex-1 overflow-y-auto px-6 pb-6">{shown ? body[shown]() : null}</div>
          {askDiscard && profile.dirty ? (
            <div role="alert" className="flex shrink-0 items-center justify-between gap-3 border-t border-border px-6 py-3">
              <span className="text-xs text-muted-foreground">Your profile has changes that are not saved.</span>
              <div className="flex gap-2">
                <Button type="button" size="sm" variant="ghost" onClick={() => setAskDiscard(false)}>
                  Keep editing
                </Button>
                <Button type="button" size="sm" variant="destructive" onClick={close}>
                  Discard
                </Button>
              </div>
            </div>
          ) : null}
        </div>
      </DialogContent>
    </Dialog>
  );
}
