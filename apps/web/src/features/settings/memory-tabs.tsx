'use client';

/** What the agent remembers: its notes, the changes it made, and the ones it suggests. */
import { RefreshCw, RotateCcw } from 'lucide-react';
import { type MemoryOp } from '@agent/agent-models';
import { formatRelativeTime } from '@/lib/format-relative-time';
import { Button } from '@/components/ui/button';
import { ScrollArea } from '@/components/ui/scroll-area';
import { cn } from '@/lib/utils';

export function NotesTab({ notes }: { notes: string }) {
  const trimmed = notes.trim();
  return (
    <div className="flex flex-col gap-2">
      <p className="text-xs text-muted-foreground">
        Agent-managed <code className="text-xs">MEMORY.md</code> notes —
        environment, conventions, lessons learned. Saved when you say
        “remember…” in a chat.
      </p>
      {trimmed ? (
        <ScrollArea className="h-56 rounded-md border border-border bg-muted/30">
          <pre className="whitespace-pre-wrap px-3 py-2 text-xs leading-relaxed text-foreground">
            {trimmed}
          </pre>
        </ScrollArea>
      ) : (
        <p className="rounded-md border border-dashed border-border bg-muted/40 px-3 py-3 text-xs text-muted-foreground">
          No agent notes yet.
        </p>
      )}
    </div>
  );
}

export function HistoryTab({
  ops,
  revertingId,
  confirmRevertId,
  onRevert,
  onConfirmRevert,
  onRefresh,
  refreshing,
}: {
  ops: MemoryOp[];
  revertingId: string | null;
  confirmRevertId: string | null;
  onRevert: (opId: string) => void;
  onConfirmRevert: (opId: string | null) => void;
  onRefresh: () => void;
  refreshing: boolean;
}) {
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between">
        <p className="text-xs text-muted-foreground">Recent memory writes</p>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-7 px-2 text-xs text-muted-foreground"
          onClick={onRefresh}
          disabled={refreshing}
        >
          <RefreshCw className={cn('size-3', refreshing && 'animate-spin')} />
          Refresh
        </Button>
      </div>
      {ops.length === 0 ? (
        <p className="rounded-md border border-dashed border-border bg-muted/40 px-3 py-3 text-xs text-muted-foreground">
          No memory writes yet. Say “remember…” in a chat to create one.
        </p>
      ) : (
        <ScrollArea className="h-64 rounded-md border border-border">
          <ul role="list" className="flex flex-col divide-y divide-border">
            {ops.map((op) => {
              const target = typeof op.target === 'string' ? op.target : 'file';
              const isReverting = revertingId === op.id;
              return (
                <li key={op.id} className="flex flex-col gap-1.5 px-3 py-2.5">
                  <div className="flex items-center gap-2">
                    <span
                      className={cn(
                        'inline-flex h-4 items-center rounded px-1.5 type-caption font-medium',
                        op.action === 'add' && 'bg-primary/10 text-primary',
                        op.action === 'patch' &&
                          'bg-[var(--warning)]/15 text-[var(--warning-fg)]',
                        op.action === 'remove' &&
                          'bg-destructive/10 text-destructive',
                      )}
                    >
                      {op.action}
                    </span>
                    <span className="type-caption font-medium text-muted-foreground">
                      {target}
                    </span>
                    <span className="type-caption ml-auto text-muted-foreground">
                      {formatRelativeTime(op.ts)}
                    </span>
                  </div>
                  <p className="text-xs text-foreground">{op.reason}</p>
                  {op.content ? (
                    <p className="type-caption line-clamp-2 whitespace-pre-wrap text-muted-foreground">
                      {op.content}
                    </p>
                  ) : null}
                  <div className="flex justify-end">
                    {confirmRevertId === op.id ? (
                      <div
                        className="flex items-center gap-1.5 rounded-md border border-border/60 bg-muted/40 px-2 py-1"
                        role="status"
                      >
                        <span className="type-caption text-muted-foreground">
                          Revert?
                        </span>
                        <Button
                          type="button"
                          variant="destructive"
                          size="sm"
                          className="type-caption h-6 px-2"
                          disabled={isReverting}
                          onClick={() => onRevert(op.id)}
                        >
                          {isReverting ? 'Reverting…' : 'Yes, revert'}
                        </Button>
                        <Button
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="type-caption h-6 px-2"
                          onClick={() => onConfirmRevert(null)}
                        >
                          Cancel
                        </Button>
                      </div>
                    ) : (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className="type-caption h-6 px-2 text-muted-foreground"
                        disabled={isReverting}
                        aria-label={`Revert: ${op.reason}`}
                        onClick={() => onConfirmRevert(op.id)}
                      >
                        <RotateCcw className="size-3" />
                        {isReverting ? 'Reverting…' : 'Revert'}
                      </Button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        </ScrollArea>
      )}
    </div>
  );
}

/** Memory the learning loop proposed; nothing is written until approved here. */
export function SuggestionsTab({
  pending,
  resolvingId,
  onResolve,
}: {
  pending: MemoryOp[];
  resolvingId: string | null;
  onResolve: (opId: string, decision: 'approve' | 'reject') => void;
}) {
  if (pending.length === 0) {
    return (
      <p className="rounded-md border border-dashed border-border bg-muted/40 px-3 py-3 text-xs text-muted-foreground">
        No suggestions. After a chat goes quiet, the agent may suggest facts to
        remember; they wait here for you.
      </p>
    );
  }
  return (
    <ScrollArea className="h-64 rounded-md border border-border">
      <ul role="list" className="flex flex-col divide-y divide-border">
        {pending.map((op) => {
          const target =
            op.target === 'user'
              ? 'Profile'
              : op.target === 'notes'
                ? 'Agent notes'
                : 'Other';
          const busy = resolvingId === op.id;
          return (
            <li key={op.id} className="flex flex-col gap-1.5 px-3 py-2.5">
              <div className="flex items-center gap-2">
                <span className="type-caption font-medium text-muted-foreground">
                  {target}
                </span>
                <span className="type-caption text-muted-foreground">
                  {op.evidence === 'user-said' ? 'you said this' : 'inferred'}
                </span>
                <span className="type-caption ml-auto text-muted-foreground">
                  {formatRelativeTime(op.ts)}
                </span>
              </div>
              {op.content ? (
                <p className="text-xs whitespace-pre-wrap text-foreground">
                  {op.content}
                </p>
              ) : null}
              <p className="type-caption text-muted-foreground">{op.reason}</p>
              <div className="flex justify-end gap-1.5">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="type-caption h-6 px-2"
                  disabled={busy}
                  onClick={() => onResolve(op.id, 'reject')}
                >
                  Dismiss
                </Button>
                <Button
                  type="button"
                  size="sm"
                  className="type-caption h-6 px-2"
                  disabled={busy}
                  onClick={() => onResolve(op.id, 'approve')}
                >
                  Save to memory
                </Button>
              </div>
            </li>
          );
        })}
      </ul>
    </ScrollArea>
  );
}
