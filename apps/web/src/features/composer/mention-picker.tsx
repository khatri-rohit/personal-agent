'use client';

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type {
  FileMentionAttachment,
  Thread,
  WorkspaceFileEntry,
} from '@agent/agent-models';
import { MAX_FILE_MENTIONS } from '@agent/agent-models';
import { cn } from '@/lib/utils';
import {
  ChevronRight,
  File,
  FlaskConical,
  Folder,
  FolderTree,
  MessageSquareText,
  X,
} from 'lucide-react';

import {
  buildFileTree,
  expandToPaths,
  flattenVisibleTree,
  parentPath,
  rankFileHits,
  type FileTreeNode,
} from './file-mention';
import {
  filterMentionThreads,
  ThreadMentionPicker,
} from './thread-mention-picker';

export type MentionKeyHandler = (event: {
  key: string;
  preventDefault: () => void;
}) => boolean;

export function FileMentionChip({
  mention,
  selected = false,
  onSelect,
  onRemove,
}: {
  mention: FileMentionAttachment;
  selected?: boolean;
  onSelect?: () => void;
  onRemove?: () => void;
}) {
  const Icon = mention.type === 'folder' ? Folder : File;
  return (
    <span
      className={cn(
        'inline-flex max-w-[16rem] items-center gap-1 rounded-md py-0.5 pl-1.5 pr-1 text-xs ring-1',
        selected
          ? 'bg-primary/15 text-foreground ring-primary/45'
          : 'bg-muted/80 text-foreground/90 ring-border/50',
      )}
    >
      <Icon
        className="size-3.5 shrink-0 text-muted-foreground"
        aria-label={
          mention.type === 'folder' ? 'Attached folder' : 'Attached file'
        }
      />
      <button
        type="button"
        className="min-w-0 truncate text-left"
        onClick={onSelect}
        aria-pressed={selected}
        title={mention.path}
      >
        {mention.name}
      </button>
      {onRemove ? (
        <button
          type="button"
          className="rounded-sm p-0.5 text-muted-foreground hover:text-foreground"
          aria-label={`Remove ${mention.name}`}
          onClick={onRemove}
        >
          <X className="size-3" />
        </button>
      ) : null}
    </span>
  );
}

function FileKindMark({
  name,
  kind,
}: {
  name: string;
  kind: 'file' | 'folder';
}) {
  if (kind === 'folder') {
    return <Folder className="size-3.5 shrink-0 text-muted-foreground" />;
  }
  if (/\.(test|spec)\./i.test(name)) {
    return <FlaskConical className="size-3.5 shrink-0 text-emerald-400" />;
  }
  const ext = name.includes('.')
    ? name.slice(name.lastIndexOf('.') + 1).toLowerCase()
    : '';
  const label =
    ext.length > 0 && ext.length <= 4 ? ext.slice(0, 3).toUpperCase() : '';
  if (!label) {
    return <File className="size-3.5 shrink-0 text-muted-foreground" />;
  }
  const tone =
    ext === 'ts' || ext === 'tsx'
      ? 'bg-sky-600'
      : ext === 'js' || ext === 'jsx'
        ? 'bg-amber-500'
        : 'bg-muted-foreground/70';
  return (
    <span
      className={cn(
        'inline-flex h-4 min-w-4 items-center justify-center rounded-[3px] px-0.5 text-[8px] font-bold text-white',
        tone,
      )}
    >
      {label}
    </span>
  );
}

type RootRow =
  | { kind: 'hit'; entry: WorkspaceFileEntry }
  | { kind: 'category'; id: 'files' | 'threads'; label: string };

export function MentionPicker({
  workspaceBound,
  files,
  threads,
  query,
  selectedFilePaths,
  selectedThreadIds,
  onPickFile,
  onPickThread,
  keyHandlerRef,
}: {
  workspaceBound: boolean;
  files: WorkspaceFileEntry[];
  threads: Thread[];
  query: string;
  selectedFilePaths: Set<string>;
  selectedThreadIds: Set<string>;
  onPickFile: (entry: WorkspaceFileEntry) => void;
  onPickThread: (thread: Thread) => void;
  keyHandlerRef: React.MutableRefObject<MentionKeyHandler | null>;
}) {
  const [activeIndex, setActiveIndex] = useState(0);
  const [panel, setPanel] = useState<'root' | 'files' | 'threads'>('root');
  const [flyoutIndex, setFlyoutIndex] = useState(0);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const listRef = useRef<HTMLDivElement>(null);
  const tree = useMemo(() => buildFileTree(files), [files]);
  const hits = useMemo(
    () => (workspaceBound ? rankFileHits(files, query) : []),
    [workspaceBound, files, query],
  );

  const rootRows = useMemo<RootRow[]>(() => {
    if (!workspaceBound) return [];
    const rows: RootRow[] = hits.map((entry) => ({ kind: 'hit', entry }));
    rows.push({ kind: 'category', id: 'files', label: 'Files & Folders' });
    rows.push({ kind: 'category', id: 'threads', label: 'Past Chats' });
    return rows;
  }, [workspaceBound, hits]);

  const visibleTree = useMemo(
    () => flattenVisibleTree(tree, expanded),
    [tree, expanded],
  );

  const flyout =
    workspaceBound &&
    (panel === 'files' || panel === 'threads'
      ? panel
      : rootRows[activeIndex]?.kind === 'category'
        ? rootRows[activeIndex].id
        : null);

  useEffect(() => {
    setActiveIndex(0);
    setFlyoutIndex(0);
    setPanel('root');
    setExpanded(query.trim() ? expandToPaths(files, query) : new Set());
  }, [query, files]);

  useEffect(() => {
    const node = listRef.current?.querySelector('[data-active="true"]');
    node?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex, flyoutIndex, panel, visibleTree.length]);

  const filesAtCap = selectedFilePaths.size >= MAX_FILE_MENTIONS;
  const visibleThreads = useMemo(
    () => filterMentionThreads(threads, query),
    [threads, query],
  );

  const pickEntry = (entry: WorkspaceFileEntry) => {
    if (selectedFilePaths.has(entry.path)) return;
    if (filesAtCap) return;
    onPickFile(entry);
  };

  const toggleFolder = (path: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  useLayoutEffect(() => {
    keyHandlerRef.current = (event) => {
      if (!workspaceBound) {
        if (event.key === 'ArrowDown') {
          event.preventDefault();
          setActiveIndex((index) =>
            Math.min(index + 1, Math.max(visibleThreads.length - 1, 0)),
          );
          return true;
        }
        if (event.key === 'ArrowUp') {
          event.preventDefault();
          setActiveIndex((index) => Math.max(index - 1, 0));
          return true;
        }
        if (event.key === 'Enter') {
          event.preventDefault();
          const thread = visibleThreads[activeIndex];
          if (thread && !selectedThreadIds.has(thread.id)) onPickThread(thread);
          return true;
        }
        return false;
      }

      const inFlyout = panel === 'files' || panel === 'threads';
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        if (inFlyout && panel === 'files') {
          setFlyoutIndex((index) =>
            Math.min(index + 1, Math.max(visibleTree.length - 1, 0)),
          );
        } else if (inFlyout && panel === 'threads') {
          setFlyoutIndex((index) =>
            Math.min(index + 1, Math.max(visibleThreads.length - 1, 0)),
          );
        } else {
          setActiveIndex((index) => Math.min(index + 1, rootRows.length - 1));
        }
        return true;
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault();
        if (inFlyout) setFlyoutIndex((index) => Math.max(index - 1, 0));
        else setActiveIndex((index) => Math.max(index - 1, 0));
        return true;
      }
      if (event.key === 'ArrowRight') {
        const row = rootRows[activeIndex];
        if (!inFlyout && row?.kind === 'category') {
          event.preventDefault();
          setPanel(row.id);
          setFlyoutIndex(0);
          return true;
        }
        if (panel === 'files') {
          const current = visibleTree[flyoutIndex]?.node;
          if (current?.kind === 'folder') {
            event.preventDefault();
            setExpanded((prev) => new Set(prev).add(current.path));
            return true;
          }
        }
        return false;
      }
      if (event.key === 'ArrowLeft') {
        if (inFlyout) {
          event.preventDefault();
          setPanel('root');
          return true;
        }
        return false;
      }
      if (event.key === 'Enter') {
        event.preventDefault();
        if (panel === 'files') {
          const current = visibleTree[flyoutIndex]?.node;
          if (current) pickEntry(current);
          return true;
        }
        if (panel === 'threads') {
          const thread = visibleThreads[flyoutIndex];
          if (thread && !selectedThreadIds.has(thread.id)) onPickThread(thread);
          return true;
        }
        const row = rootRows[activeIndex];
        if (!row) return true;
        if (row.kind === 'hit') {
          pickEntry(row.entry);
          return true;
        }
        setPanel(row.id);
        setFlyoutIndex(0);
        return true;
      }
      if (event.key === 'Escape') {
        if (inFlyout) {
          event.preventDefault();
          setPanel('root');
          return true;
        }
        return false;
      }
      return false;
    };
    return () => {
      keyHandlerRef.current = null;
    };
  });

  if (!workspaceBound) {
    return (
      <div className="absolute inset-x-0 bottom-full z-40 mb-2 flex justify-start">
        <ThreadMentionPicker
          threads={threads}
          query={query}
          activeIndex={activeIndex}
          onActiveIndexChange={setActiveIndex}
          selectedIds={selectedThreadIds}
          onPick={onPickThread}
        />
      </div>
    );
  }

  return (
    <div className="absolute bottom-full left-0 z-40 mb-2 flex items-stretch gap-1">
      <div
        className="w-[min(22rem,calc(100vw-2rem))] overflow-hidden rounded-lg bg-popover shadow-[0_8px_32px_oklch(0_0_0/0.35)] ring-1 ring-border/50"
        role="listbox"
        aria-label="Attach a file, folder, or thread"
      >
        <div ref={listRef} className="max-h-[18rem] overflow-y-auto py-1">
          {rootRows.map((row, index) => {
            if (row.kind === 'hit') {
              const already = selectedFilePaths.has(row.entry.path);
              const disabled = already || (filesAtCap && !already);
              const active = panel === 'root' && index === activeIndex;
              return (
                <button
                  key={`hit:${row.entry.kind}:${row.entry.path}`}
                  type="button"
                  role="option"
                  aria-selected={active}
                  data-active={active ? 'true' : 'false'}
                  disabled={disabled}
                  className={cn(
                    'flex h-9 w-full items-center gap-2.5 px-3 text-left text-sm',
                    active && 'bg-accent/80',
                    disabled && 'opacity-50',
                  )}
                  onMouseEnter={() => {
                    setPanel('root');
                    setActiveIndex(index);
                  }}
                  onClick={() => {
                    if (!disabled) pickEntry(row.entry);
                  }}
                >
                  <FileKindMark name={row.entry.name} kind={row.entry.kind} />
                  <span className="min-w-0 flex-1 truncate">
                    {row.entry.name}
                  </span>
                  <span className="max-w-[9rem] shrink-0 truncate text-xs text-muted-foreground">
                    {already ? 'Added' : parentPath(row.entry.path)}
                  </span>
                </button>
              );
            }
            const active =
              (panel === 'root' && index === activeIndex) || panel === row.id;
            return (
              <button
                key={row.id}
                type="button"
                role="option"
                aria-selected={active}
                data-active={active ? 'true' : 'false'}
                className={cn(
                  'flex h-9 w-full items-center gap-2.5 px-3 text-left text-sm',
                  active && 'bg-accent/80',
                  hits.length > 0 &&
                    row.id === 'files' &&
                    'mt-1 border-t border-border/40',
                )}
                onMouseEnter={() => {
                  setActiveIndex(index);
                  setPanel(row.id);
                  setFlyoutIndex(0);
                }}
                onClick={() => {
                  setActiveIndex(index);
                  setPanel(row.id);
                  setFlyoutIndex(0);
                }}
              >
                {row.id === 'files' ? (
                  <FolderTree className="size-3.5 shrink-0 text-muted-foreground" />
                ) : (
                  <MessageSquareText className="size-3.5 shrink-0 text-muted-foreground" />
                )}
                <span className="min-w-0 flex-1 truncate">{row.label}</span>
                <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />
              </button>
            );
          })}
        </div>
      </div>
      {flyout === 'files' ? (
        <FileTreePanel
          rows={visibleTree}
          activeIndex={flyoutIndex}
          selectedPaths={selectedFilePaths}
          atCap={filesAtCap}
          expanded={expanded}
          onActiveIndexChange={setFlyoutIndex}
          onToggle={toggleFolder}
          onPick={pickEntry}
        />
      ) : null}
      {flyout === 'threads' ? (
        <ThreadMentionPicker
          threads={threads}
          query={query}
          activeIndex={flyoutIndex}
          onActiveIndexChange={setFlyoutIndex}
          selectedIds={selectedThreadIds}
          onPick={onPickThread}
          embedded
        />
      ) : null}
    </div>
  );
}

function FileTreePanel({
  rows,
  activeIndex,
  selectedPaths,
  atCap,
  expanded,
  onActiveIndexChange,
  onToggle,
  onPick,
}: {
  rows: { node: FileTreeNode; depth: number }[];
  activeIndex: number;
  selectedPaths: Set<string>;
  atCap: boolean;
  expanded: ReadonlySet<string>;
  onActiveIndexChange: (index: number) => void;
  onToggle: (path: string) => void;
  onPick: (entry: WorkspaceFileEntry) => void;
}) {
  const listRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const node = listRef.current?.querySelector('[data-active="true"]');
    node?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex, rows.length]);

  return (
    <div
      className="w-[16.5rem] overflow-hidden rounded-lg bg-popover shadow-[0_8px_32px_oklch(0_0_0/0.35)] ring-1 ring-border/50"
      role="listbox"
      aria-label="Files and folders"
    >
      <div ref={listRef} className="max-h-[18rem] overflow-y-auto py-1">
        {rows.length === 0 ? (
          <p className="px-3 py-6 text-center text-sm text-muted-foreground">
            No files in this workspace
          </p>
        ) : (
          rows.map((row, index) => {
            const already = selectedPaths.has(row.node.path);
            const disabled = already || (atCap && !already);
            const active = index === activeIndex;
            const open =
              row.node.kind === 'folder' && expanded.has(row.node.path);
            return (
              <div
                key={`${row.node.kind}:${row.node.path}`}
                className={cn(
                  'flex h-8 w-full items-center text-sm',
                  active && 'bg-accent/80',
                  disabled && 'opacity-50',
                )}
                data-active={active ? 'true' : 'false'}
                onMouseEnter={() => onActiveIndexChange(index)}
              >
                {row.node.kind === 'folder' ? (
                  <button
                    type="button"
                    tabIndex={-1}
                    className="flex size-7 shrink-0 items-center justify-center text-muted-foreground"
                    style={{ marginLeft: row.depth * 12 }}
                    aria-label={
                      open
                        ? `Collapse ${row.node.name}`
                        : `Expand ${row.node.name}`
                    }
                    onClick={() => onToggle(row.node.path)}
                  >
                    <ChevronRight
                      className={cn(
                        'size-3.5 transition-transform',
                        open && 'rotate-90',
                      )}
                    />
                  </button>
                ) : (
                  <span
                    className="size-7 shrink-0"
                    style={{ marginLeft: row.depth * 12 }}
                  />
                )}
                <button
                  type="button"
                  role="option"
                  aria-selected={active}
                  disabled={disabled}
                  className="flex min-w-0 flex-1 items-center gap-2 py-1 pr-3 text-left"
                  onClick={() => {
                    if (!disabled) {
                      onPick({
                        path: row.node.path,
                        name: row.node.name,
                        kind: row.node.kind,
                      });
                    }
                  }}
                >
                  <FileKindMark name={row.node.name} kind={row.node.kind} />
                  <span className="min-w-0 truncate">{row.node.name}</span>
                  {already ? (
                    <span className="ml-auto shrink-0 text-xs text-muted-foreground">
                      Added
                    </span>
                  ) : null}
                </button>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
