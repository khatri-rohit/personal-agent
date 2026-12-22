'use client';

/** The user's profile (USER.md) as editable text, with its size budget. */
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';

export function ProfileTab({
  draft,
  onDraft,
  cap,
  overBy,
  overCap,
  isDirty,
}: {
  draft: string;
  onDraft: (value: string) => void;
  cap: number;
  overBy: number;
  overCap: boolean;
  isDirty: boolean;
}) {
  return (
    <div className="flex flex-col gap-2">
      {draft.trim() === '' ? (
        <p className="rounded-md border border-dashed border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
          Nothing saved yet — the agent will not invent a biography. Write what
          you want it to remember across threads.
        </p>
      ) : null}

      <Label
        htmlFor="about-user"
        className="type-caption text-muted-foreground"
      >
        About you
      </Label>
      <Textarea
        id="about-user"
        value={draft}
        rows={10}
        placeholder={
          'Name: Alex\nRole: staff engineer\nTimezone: IST (UTC+5:30)\nPrefs: concise BLUF answers, show trade-offs\nStack: TypeScript, Nx, Next.js'
        }
        onChange={(event) => onDraft(event.target.value)}
        // It is a file (USER.md), so it reads like one: mono, calmer size,
        // bounded height so the dialog never outgrows the screen.
        className="max-h-[50vh] min-h-64 resize-y font-mono text-[0.8125rem] leading-[1.6]"
      />

      <div className="flex items-start justify-between gap-3">
        {overCap ? (
          <p className="type-caption text-destructive">
            Over cap by {overBy} chars — consolidate first.
          </p>
        ) : isDirty ? (
          <p className="type-caption text-muted-foreground">
            Unsaved changes — Save to persist to{' '}
            <code className="type-caption">USER.md</code>.
          </p>
        ) : (
          <span />
        )}
        <CharBudgetBar used={draft.length} cap={cap} />
      </div>
    </div>
  );
}

function CharBudgetBar({ used, cap }: { used: number; cap: number }) {
  const ratio = Math.min(used / Math.max(cap, 1), 1);
  // Neutral until it matters: a full-width accent bar read as a loading or
  // error state at 39%.
  const barColor =
    used > cap
      ? 'bg-destructive'
      : ratio > 0.8
        ? 'bg-[var(--warning)]'
        : 'bg-subtle-foreground/60';
  return (
    <div className="flex shrink-0 items-center gap-2">
      <div className="h-1 w-20 overflow-hidden rounded-full bg-muted">
        <div
          className={cn('h-full transition-all', barColor)}
          style={{ width: `${ratio * 100}%` }}
          aria-hidden
        />
      </div>
      <p
        className="type-caption whitespace-nowrap text-subtle-foreground tabular-nums"
        aria-live="polite"
      >
        {used}/{cap} chars · ~{Math.ceil(used / 4)} tokens
      </p>
    </div>
  );
}
