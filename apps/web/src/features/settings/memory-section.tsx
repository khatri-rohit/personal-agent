/** What the agent remembers: what it suggests, its notes, and the changes it made. */
import { useCallback, useEffect, useState } from 'react';
import { RotateCcw } from 'lucide-react';
import { errorText, type MemoryOp } from '@agent/agent-models';

import { fetchMemory, resolvePendingMemory, revertMemoryOp } from '@/api/agent-client';
import { Button } from '@/components/ui/button';
import { toastError, toastSuccess } from '@/hooks/use-toast';
import { formatRelativeTime } from '@/lib/format-relative-time';
import { cn } from '@/lib/utils';
import { refreshSuggestions, useSuggestions } from './memory-suggestions';
import { SettingGroup, SettingNote } from './setting-parts';

const RECENT_CHANGES = 12;

export function MemorySection() {
  const suggestions = useSuggestions();
  const [notes, setNotes] = useState('');
  const [changes, setChanges] = useState<MemoryOp[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const memory = await fetchMemory();
      setNotes(memory.files.notes.trim());
      setChanges(memory.ops.filter((op) => op.status === 'applied').slice(-RECENT_CHANGES).reverse());
      setLoaded(true);
    } catch (error) {
      toastError(errorText(error), 'Could not load the memory');
    }
  }, []);
  useEffect(() => {
    void load();
    refreshSuggestions();
  }, [load]);

  const act = async (id: string, work: () => Promise<unknown>, done: string) => {
    setBusyId(id);
    try {
      await work();
      toastSuccess(done);
      refreshSuggestions();
      await load();
    } catch (error) {
      toastError(errorText(error), 'Memory was not changed');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="flex flex-col gap-6">
      <SettingGroup title="Suggestions" description="After a chat goes quiet, the agent may suggest something to remember. Nothing is saved until you say so.">
        {suggestions.length === 0 ? <p className="type-caption py-2.5 text-subtle-foreground">None waiting.</p> : null}
        {suggestions.map((op) => (
          <OpRow
            key={op.id}
            op={op}
            label={`${targetName(op)} · ${EVIDENCE_NAMES[op.evidence]}`}
          >
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={busyId === op.id}
              onClick={() => void act(op.id, () => resolvePendingMemory(op.id, 'reject'), 'Suggestion dismissed.')}
            >
              Dismiss
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busyId === op.id}
              onClick={() => void act(op.id, () => resolvePendingMemory(op.id, 'approve'), 'Saved. It applies from the next message.')}
            >
              Remember
            </Button>
          </OpRow>
        ))}
      </SettingGroup>
      <SettingGroup title="Notes" description="What the agent wrote down for every chat. Say “remember…” in a chat to add something.">
        {notes ? (
          <pre className="py-2.5 font-sans text-xs leading-relaxed whitespace-pre-wrap text-foreground">{notes}</pre>
        ) : (
          <SettingNote>{loaded ? 'No notes yet.' : 'Loading…'}</SettingNote>
        )}
      </SettingGroup>
      {changes.length > 0 ? (
        <SettingGroup title="Recent changes" description="Undo one that is wrong.">
          {changes.map((op) => (
            <OpRow key={op.id} op={op} label={`${targetName(op)} · ${ACTION_NAMES[op.action]}`}>
              <UndoButton busy={busyId === op.id} onUndo={() => void act(op.id, () => revertMemoryOp(op.id), 'Undone. It applies from the next message.')} />
            </OpRow>
          ))}
        </SettingGroup>
      ) : null}
    </div>
  );
}

const EVIDENCE_NAMES: Record<MemoryOp['evidence'], string> = {
  'user-said': 'you said this',
  observed: 'the agent noticed this',
  external: 'from a page or file',
};
const ACTION_NAMES: Record<MemoryOp['action'], string> = { add: 'added', patch: 'changed', remove: 'removed' };

function targetName({ target }: MemoryOp): string {
  if (target === 'user') return 'Profile';
  return target === 'notes' ? 'Notes' : 'Other';
}

function OpRow({ op, label, children }: { op: MemoryOp; label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5 py-2.5">
      <div className="type-caption flex justify-between gap-3 text-muted-foreground">
        <span>{label}</span>
        <span className="shrink-0">{formatRelativeTime(op.ts)}</span>
      </div>
      {op.content ? <p className="text-xs whitespace-pre-wrap text-foreground">{op.content}</p> : null}
      <div className="flex items-end justify-between gap-3">
        <p className="type-caption min-w-0 text-subtle-foreground">{op.reason}</p>
        <div className="flex shrink-0 gap-1.5">{children}</div>
      </div>
    </div>
  );
}

/** Asks once: undoing is itself not undone here. */
function UndoButton({ busy, onUndo }: { busy: boolean; onUndo: () => void }) {
  const [asked, setAsked] = useState(false);
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      disabled={busy}
      className={cn(asked && 'text-destructive')}
      onClick={() => (asked ? onUndo() : setAsked(true))}
      onBlur={() => setAsked(false)}
    >
      <RotateCcw className="size-3.5" aria-hidden />
      {asked ? 'Undo this change?' : 'Undo'}
    </Button>
  );
}
