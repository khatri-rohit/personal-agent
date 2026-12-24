/** The user's profile (USER.md) as text they can edit, with its size budget. */
import { useCallback, useEffect, useState } from 'react';
import { DEFAULT_MEMORY_CAPS, errorText } from '@agent/agent-models';

import { fetchMemory, saveUserMemory } from '@/api/agent-client';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Textarea } from '@/components/ui/textarea';
import { toastError, toastSuccess } from '@/hooks/use-toast';
import { cn } from '@/lib/utils';

const CAP = DEFAULT_MEMORY_CAPS.userChars;

/** Held by the window, not the section: a draft outlives a look at another section. */
export function useProfileDraft(open: boolean) {
  const [draft, setDraft] = useState('');
  /** Null until it is loaded: an empty box could be saved over a profile that did not load. */
  const [saved, setSaved] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    try {
      const { files } = await fetchMemory();
      setSaved(files.user);
      setDraft(files.user);
      setError(null);
    } catch (err) {
      setError(errorText(err));
    }
  }, []);
  useEffect(() => {
    if (open) void load();
    else setSaved(null);
  }, [open, load]);

  const save = async () => {
    setSaving(true);
    try {
      await saveUserMemory(draft);
      setSaved(draft);
      toastSuccess('Profile saved. It applies from the next message.');
    } catch (err) {
      toastError(errorText(err), 'Could not save the profile');
    } finally {
      setSaving(false);
    }
  };

  const dirty = saved !== null && draft !== saved;
  return { draft, setDraft, loaded: saved !== null, error, load, dirty, saving, save };
}

export function ProfileSection({ profile }: { profile: ReturnType<typeof useProfileDraft> }) {
  const { draft, setDraft, loaded, error, load, dirty, saving, save } = profile;
  const over = draft.length - CAP;
  if (!loaded)
    return error ? (
      <div className="flex flex-col items-start gap-2">
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
        <Button type="button" size="sm" variant="outline" onClick={() => void load()}>
          Try again
        </Button>
      </div>
    ) : (
      <p className="type-caption text-muted-foreground">Loading…</p>
    );
  return (
    <div className="flex flex-col gap-2">
      <Label htmlFor="about-user" className="type-caption text-muted-foreground">
        What the agent should know about you in every chat
      </Label>
      <Textarea
        id="about-user"
        value={draft}
        rows={12}
        placeholder={'Name: Alex\nRole: staff engineer\nTimezone: IST (UTC+5:30)\nAnswers: short, with the trade-offs\nStack: TypeScript, Next.js'}
        onChange={(event) => setDraft(event.target.value)}
        className="min-h-64 resize-y font-mono text-[0.8125rem] leading-[1.6]"
      />
      <div className="flex items-center justify-between gap-3">
        <span className={cn('type-caption tabular-nums', over > 0 ? 'text-destructive' : 'text-subtle-foreground')} aria-live="polite">
          {over > 0 ? `${over} characters too long: shorten it to save` : `${draft.length} of ${CAP} characters`}
        </span>
        <div className="flex items-center gap-2">
          {!dirty ? <span className="type-caption text-subtle-foreground">{draft ? 'Saved' : ''}</span> : null}
          <Button type="button" size="sm" disabled={!dirty || over > 0 || saving} onClick={() => void save()}>
            {saving ? 'Saving…' : 'Save profile'}
          </Button>
        </div>
      </div>
    </div>
  );
}
