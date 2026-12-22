'use client';

/** The settings dialog: loads the memory files and model settings once, and hands each tab its part. */
import { useCallback, useEffect, useState } from 'react';
import { Check, Trash2 } from 'lucide-react';
import {
  DEFAULT_MEMORY_CAPS,
  type MemoryOp,
  type ModelSettings,
} from '@agent/agent-models';
import {
  fetchMemory,
  fetchPendingMemory,
  getModelSettings,
  putModelSettings,
  resolvePendingMemory,
  revertMemoryOp,
  saveUserMemory,
} from '@/api/agent-client';
import { toastError, toastSuccess } from '@/hooks/use-toast';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { cn } from '@/lib/utils';
import { describeError } from './describe-error';
import { ProfileTab } from './profile-tab';
import { NotesTab, SuggestionsTab, HistoryTab } from './memory-tabs';
import { ModelsTab } from './models-tab';

type Tab = 'profile' | 'notes' | 'history' | 'suggestions' | 'models';

export function SettingsDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [tab, setTab] = useState<Tab>('profile');
  const [loading, setLoading] = useState(false);
  const [draft, setDraft] = useState('');
  const [loadedUser, setLoadedUser] = useState('');
  const [notes, setNotes] = useState('');
  const [ops, setOps] = useState<MemoryOp[]>([]);
  const [pending, setPending] = useState<MemoryOp[]>([]);
  const [resolvingId, setResolvingId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [confirmRevertId, setConfirmRevertId] = useState<string | null>(null);
  const [revertingId, setRevertingId] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [modelSettings, setModelSettings] = useState<ModelSettings | null>(
    null,
  );
  const [modelSettingsSaving, setModelSettingsSaving] = useState(false);
  const [modelSettingsError, setModelSettingsError] = useState<string | null>(
    null,
  );

  // Load model-role settings once on open; the Models tab edits them.
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void getModelSettings()
      .then((view) => {
        if (cancelled) return;
        setModelSettings(view.settings);
        setModelSettingsError(null);
      })
      .catch((err) => {
        if (!cancelled)
          setModelSettingsError(
            err instanceof Error ? err.message : String(err),
          );
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  const loadAll = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    else setRefreshing(true);
    try {
      const [memory, suggestions] = await Promise.all([
        fetchMemory(),
        fetchPendingMemory(),
      ]);
      setPending(suggestions);
      setDraft(memory.files.user);
      setLoadedUser(memory.files.user);
      setNotes(memory.files.notes);
      setOps(
        memory.ops
          .filter((op) => op.status === 'applied')
          .slice(-12)
          .reverse(),
      );
    } catch (error) {
      toastError(describeError(error), 'Could not load profile');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    void loadAll();
    setConfirmDiscard(false);
    setTab('profile');
  }, [open, loadAll]);

  // USER.md is the contract: free-form text the agent reads every run.
  // Editing is a plain textarea — no structure imposed, nothing lost.
  const isDirty = draft !== loadedUser;
  const cap = DEFAULT_MEMORY_CAPS.userChars;
  const overBy = draft.length - cap;
  const overCap = overBy > 0;
  const canSave = !saving && isDirty && !overCap;

  const handleOpenChange = (next: boolean) => {
    if (!next && isDirty && !confirmDiscard) {
      setConfirmDiscard(true);
      return;
    }
    setConfirmDiscard(false);
    onOpenChange(next);
  };

  const handleSave = async () => {
    if (!canSave) return;
    setSaving(true);
    try {
      await saveUserMemory(draft);
      setLoadedUser(draft);
      toastSuccess('Profile saved. It applies on the next run.');
      void loadAll(true);
    } catch (error) {
      toastError(describeError(error), 'Could not save profile');
    } finally {
      setSaving(false);
    }
  };

  const handleResolve = async (
    opId: string,
    decision: 'approve' | 'reject',
  ) => {
    setResolvingId(opId);
    try {
      await resolvePendingMemory(opId, decision);
      toastSuccess(
        decision === 'approve'
          ? 'Saved to memory. It applies on the next run.'
          : 'Suggestion dismissed.',
      );
      await loadAll(true);
    } catch (error) {
      toastError(describeError(error), 'Could not update the suggestion');
    } finally {
      setResolvingId(null);
    }
  };

  const handleRevert = async (opId: string) => {
    setRevertingId(opId);
    try {
      await revertMemoryOp(opId);
      toastSuccess('Reverted. It applies on the next run.');
      await loadAll(true);
    } catch (error) {
      toastError(describeError(error), 'Revert failed');
    } finally {
      setRevertingId(null);
    }
  };

  const tabs: ReadonlyArray<{ id: Tab; label: string }> = [
    { id: 'profile', label: 'Profile' },
    { id: 'notes', label: 'Agent notes' },
    { id: 'history', label: 'History' },
    {
      id: 'suggestions',
      label:
        pending.length > 0 ? `Suggestions (${pending.length})` : 'Suggestions',
    },
    { id: 'models', label: 'Models' },
  ];

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      {/* Fixed size: switching tabs must never resize the dialog. The tab
          body is the one flexible row and scrolls inside it. */}
      <DialogContent className="h-[min(85vh,40rem)] grid-rows-[auto_auto_minmax(0,1fr)_auto] sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>User profile</DialogTitle>
          <DialogDescription>
            Durable <code className="text-xs">USER.md</code> facts included in
            every run. The agent can also write{' '}
            <code className="text-xs">MEMORY.md</code> notes; revert a change
            from History if it got it wrong.
          </DialogDescription>
        </DialogHeader>

        <div
          role="tablist"
          aria-label="Memory sections"
          className="flex items-center gap-1 rounded-lg bg-muted/60 p-1 text-xs"
        >
          {tabs.map((entry) => (
            <button
              key={entry.id}
              type="button"
              role="tab"
              aria-selected={tab === entry.id}
              onClick={() => setTab(entry.id)}
              className={cn(
                'flex-1 rounded-md px-2 py-1.5 font-medium transition-colors',
                tab === entry.id
                  ? 'bg-background text-foreground shadow-sm'
                  : 'text-muted-foreground hover:text-foreground',
              )}
            >
              {entry.label}
            </button>
          ))}
        </div>

        <div role="tabpanel" className="-mx-1 min-h-0 overflow-y-auto px-1">
          {loading ? (
            <ProfileSkeleton />
          ) : tab === 'profile' ? (
            <ProfileTab
              draft={draft}
              onDraft={setDraft}
              cap={cap}
              overBy={overBy}
              overCap={overCap}
              isDirty={isDirty}
            />
          ) : tab === 'notes' ? (
            <NotesTab notes={notes} />
          ) : tab === 'suggestions' ? (
            <SuggestionsTab
              pending={pending}
              resolvingId={resolvingId}
              onResolve={(opId, decision) => void handleResolve(opId, decision)}
            />
          ) : tab === 'models' ? (
            <ModelsTab
              settings={modelSettings}
              saving={modelSettingsSaving}
              error={modelSettingsError}
              onChange={setModelSettings}
              onSave={async () => {
                if (!modelSettings) return;
                setModelSettingsSaving(true);
                try {
                  const view = await putModelSettings(modelSettings);
                  setModelSettings(view.settings);
                  setModelSettingsError(null);
                } catch (err) {
                  setModelSettingsError(
                    err instanceof Error ? err.message : String(err),
                  );
                } finally {
                  setModelSettingsSaving(false);
                }
              }}
            />
          ) : (
            <HistoryTab
              ops={ops}
              revertingId={revertingId}
              confirmRevertId={confirmRevertId}
              onRevert={handleRevert}
              onConfirmRevert={setConfirmRevertId}
              onRefresh={() => void loadAll(true)}
              refreshing={refreshing}
            />
          )}
        </div>

        <DialogFooter className="mt-2">
          {confirmDiscard ? (
            <div className="flex w-full items-center justify-between gap-2">
              <span className="text-xs text-muted-foreground">
                Discard unsaved changes?
              </span>
              <div className="flex gap-2">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => setConfirmDiscard(false)}
                >
                  Keep editing
                </Button>
                <Button
                  type="button"
                  variant="destructive"
                  size="sm"
                  onClick={() => {
                    setConfirmDiscard(false);
                    onOpenChange(false);
                  }}
                >
                  Discard
                </Button>
              </div>
            </div>
          ) : tab === 'profile' ? (
            <div className="flex w-full items-center justify-between gap-2">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setDraft('')}
                disabled={draft === '' || saving}
                className="text-muted-foreground"
              >
                <Trash2 className="size-3.5" />
                Clear
              </Button>
              <div className="flex items-center gap-2">
                {/* A disabled primary "Saved" button read as broken; state
                    is a quiet label, the action appears only when needed. */}
                {!isDirty && !saving ? (
                  <span className="type-caption flex items-center gap-1 text-subtle-foreground">
                    <Check className="size-3.5" aria-hidden />
                    Saved
                  </span>
                ) : null}
                <DialogClose asChild>
                  <Button type="button" variant="ghost" disabled={saving}>
                    Close
                  </Button>
                </DialogClose>
                {isDirty || saving ? (
                  <Button
                    type="button"
                    disabled={!canSave}
                    onClick={() => void handleSave()}
                  >
                    {saving ? 'Saving…' : 'Save profile'}
                  </Button>
                ) : null}
              </div>
            </div>
          ) : (
            <DialogClose asChild>
              <Button type="button" variant="outline">
                Close
              </Button>
            </DialogClose>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function ProfileSkeleton() {
  return (
    <div className="flex flex-col gap-3" aria-busy="true" aria-live="polite">
      <div className="h-3 w-24 animate-pulse rounded bg-muted" />
      <div className="h-40 w-full animate-pulse rounded-md bg-muted" />
      <div className="h-1.5 w-full animate-pulse rounded-full bg-muted" />
      <div className="h-3 w-48 animate-pulse rounded bg-muted" />
    </div>
  );
}
