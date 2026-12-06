'use client';

import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import {
  DEFAULT_CONTEXT_WINDOW_TOKENS,
  type FileChange,
  type MessageAttachment,
  type SessionTrail,
} from '@agent/agent-models';
import type { ComposerOptions } from '@/api/agent-client';
import { fetchSessionTrail } from '@/api/thread-client';
import type {
  ChatRunState,
  SubagentActivity,
  ToolActivity,
} from '@/features/conversation/chat-store';
import {
  liveCounter,
  profileLabel,
} from '@/features/conversation/subagent-card';
import { ContextUsage } from '@/features/usage/context-usage';
import { useContextMeter } from '@/features/usage/use-context-meter';
import { formatCount } from '@/lib/utils';
import type { LucideIcon } from 'lucide-react';
import {
  Bot,
  Folder,
  GitBranch,
  GitPullRequest,
  House,
  Link2,
  Loader2,
  SquarePlus,
  Terminal,
  Wrench,
} from 'lucide-react';
import {
  buildSessionView,
  hasFileChanges,
  hasGitIdentity,
  remoteHref,
  type SessionView,
} from './session-view';

/** The trail is a cheap projection with a 2s server cache; poll on that scale. */
const TRAIL_POLL_MS = 5_000;
const CARD_FILES = 8;
const NO_ATTACHMENTS: MessageAttachment[] = [];

const ROW =
  'flex h-8 min-w-0 w-full items-center gap-2.5 rounded-md px-1.5 text-left';

function Section({ title }: { title: string }) {
  return (
    <p className="px-1.5 pb-0.5 text-[11px] font-medium tracking-wide text-muted-foreground">
      {title}
    </p>
  );
}

function Row({
  icon: Icon,
  children,
  href,
  title,
}: {
  icon: LucideIcon;
  children: ReactNode;
  href?: string;
  title?: string;
}) {
  const className = `${ROW} text-foreground`;
  const body = (
    <>
      <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
      <span className="min-w-0 flex-1 truncate">{children}</span>
    </>
  );
  if (href) {
    return (
      <a
        href={href}
        target="_blank"
        rel="noopener noreferrer"
        title={title}
        className={`${className} hover:bg-accent/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50`}
      >
        {body}
      </a>
    );
  }
  return (
    <div className={className} title={title}>
      {body}
    </div>
  );
}

function FileRow({ file }: { file: FileChange }) {
  const added = file.added ?? 0;
  const removed = file.removed ?? 0;
  const hasCounts = file.added !== undefined || file.removed !== undefined;
  return (
    <div className="flex min-w-0 items-baseline justify-between gap-3">
      <span className="min-w-0 truncate text-foreground" title={file.path}>
        {file.path}
      </span>
      {hasCounts ? (
        <DiffCounts added={added} removed={removed} />
      ) : (
        <span className="shrink-0 text-muted-foreground">{file.status}</span>
      )}
    </div>
  );
}

function DiffCounts({ added, removed }: { added: number; removed: number }) {
  return (
    <span className="shrink-0 tabular-nums">
      <span className="text-[var(--diff-added-fg)]">+{formatCount(added)}</span>{' '}
      <span className="text-[var(--diff-removed-fg)]">
        −{formatCount(removed)}
      </span>
    </span>
  );
}

function ChangesBlock({ view }: { view: SessionView }) {
  const [open, setOpen] = useState(false);
  if (!hasFileChanges(view) || !view.diff) return null;
  const { added, removed, files } = view.diff;
  const expandable = view.files.length > 0;

  return (
    <div className="pt-1.5">
      <Section title="Changes" />
      <button
        type="button"
        disabled={!expandable}
        aria-expanded={expandable ? open : undefined}
        onClick={() => expandable && setOpen((value) => !value)}
        className={`${ROW} text-foreground ${expandable ? 'hover:bg-accent/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50' : ''}`}
      >
        <SquarePlus
          className="size-4 shrink-0 text-muted-foreground"
          aria-hidden
        />
        <DiffCounts added={added} removed={removed} />
      </button>
      {open && expandable ? (
        <div className="type-ui space-y-1 px-1.5 pb-1">
          <p className="text-muted-foreground">
            {formatCount(files)} files
          </p>
          {view.files.slice(0, CARD_FILES).map((file) => (
            <FileRow key={file.path} file={file} />
          ))}
          {view.files.length > CARD_FILES ? (
            <p className="text-muted-foreground">
              {view.files.length - CARD_FILES} more
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** In-flight tools that are not the parent `delegate` wrapper of a sub-agent. */
function backgroundTasks(run: ChatRunState | null): ToolActivity[] {
  if (!run) return [];
  return run.toolActivity.filter(
    (tool) => tool.status === 'running' && tool.toolName !== 'delegate',
  );
}

function runningSubagents(run: ChatRunState | null): SubagentActivity[] {
  return (run?.subagentActivity ?? []).filter(
    (item) => item.status === 'running',
  );
}

function toolTitle(tool: ToolActivity): string {
  const raw = tool.argsPreview;
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const rec = parsed as Record<string, unknown>;
        for (const key of ['command', 'path', 'query', 'pattern', 'url']) {
          const value = rec[key];
          if (typeof value === 'string' && value.trim()) return value;
        }
      }
    } catch {
      return raw;
    }
    return raw;
  }
  return tool.toolName;
}

function toolKindIcon(toolName: string): LucideIcon {
  if (toolName === 'run_terminal') return Terminal;
  return Wrench;
}

function LiveWork({ run }: { run: ChatRunState | null }) {
  const subagents = runningSubagents(run);
  const tasks = backgroundTasks(run);
  if (subagents.length === 0 && tasks.length === 0) return null;

  return (
    <div className="mt-1.5 border-t border-border/80 pt-1.5">
      <Section title="Running" />
      {subagents.map((item) => (
        <div
          key={item.subRunId}
          className={`${ROW} text-foreground`}
          title={item.task}
        >
          <Bot className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          <span className="min-w-0 flex-1 truncate">
            <span className="text-foreground">{profileLabel(item.profile)}</span>
            <span className="text-muted-foreground">
              {' · '}
              {item.task}
            </span>
          </span>
          <span className="type-caption shrink-0 tabular-nums text-muted-foreground">
            {liveCounter(item)}
          </span>
          {item.subThreadId ? (
            <Link
              to={`/chat/${item.subThreadId}`}
              className="type-caption shrink-0 text-muted-foreground underline decoration-border underline-offset-4 hover:text-foreground"
            >
              Live
            </Link>
          ) : null}
        </div>
      ))}
      {tasks.map((tool) => {
        const Icon = toolKindIcon(tool.toolName);
        const title = toolTitle(tool);
        return (
          <div
            key={tool.toolCallId}
            className={`${ROW} text-foreground`}
            title={title}
          >
            <Icon
              className="size-4 shrink-0 text-muted-foreground"
              aria-hidden
            />
            <span className="min-w-0 flex-1 truncate">{title}</span>
            <Loader2
              className="size-3.5 shrink-0 animate-spin text-muted-foreground"
              aria-hidden
            />
          </div>
        );
      })}
    </div>
  );
}

/**
 * Session instrument: where this thread sits, how full the window is, and
 * who is working. Occupancy is always a percent and expands in this card.
 * Git and checkpoint diffs appear only when they exist. In-flight sub-agents
 * and tools are listed here, not above the composer.
 */
export function SessionCard({
  threadId,
  activeRun,
  kind,
  composerOptions,
}: {
  threadId: string;
  activeRun: ChatRunState | null;
  kind: 'home' | 'workspace';
  composerOptions: ComposerOptions;
}) {
  const [trail, setTrail] = useState<SessionTrail | null>(null);

  useEffect(() => {
    let cancelled = false;
    let timer = 0;
    const poll = async () => {
      try {
        const next = await fetchSessionTrail(threadId);
        if (!cancelled) setTrail(next);
      } catch {
        // Best-effort card: a failed poll retries on the next tick.
      }
      if (!cancelled) timer = window.setTimeout(poll, TRAIL_POLL_MS);
    };
    void poll();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [threadId]);

  const view = useMemo(() => (trail ? buildSessionView(trail) : null), [trail]);

  const meter = useContextMeter({
    threadId,
    draft: '',
    pendingAttachments: NO_ATTACHMENTS,
    composerOptions,
    contextLimit: DEFAULT_CONTEXT_WINDOW_TOKENS,
    liveRun: activeRun,
    skillHints: composerOptions.skills,
  });

  const remoteUrl = view?.remote ? remoteHref(view.remote) : null;
  const git = view ? hasGitIdentity(view) : false;
  const branchLabel = git
    ? (view?.branch ?? (view?.head ? `detached ${view.head}` : null))
    : null;
  const atHome = kind === 'home' || view?.kind === 'home';

  return (
    <aside
      aria-label="Workspace"
      className="session-card type-ui pointer-events-auto rounded-lg border border-border bg-card px-2 py-2.5 text-card-foreground shadow-md"
    >
      <Section title="Environment" />
      {view?.workspace ? (
        <Row icon={Folder} title={view.workspace.root}>
          <span className="text-foreground">{view.workspace.name}</span>
          <span className="text-muted-foreground">
            {' · '}
            {view.workspace.shortPath}
          </span>
        </Row>
      ) : atHome ? (
        <Row icon={House}>Home</Row>
      ) : null}
      {git && view?.remote ? (
        <Row icon={Link2} href={remoteUrl ?? undefined} title={view.remote}>
          {view.remote}
        </Row>
      ) : null}
      {branchLabel ? (
        <Row icon={GitBranch} title={branchLabel}>
          {branchLabel}
          {view && view.dirty > 0 ? (
            <span className="text-muted-foreground"> · {view.dirty}</span>
          ) : null}
        </Row>
      ) : null}
      {git && view?.pullRequest ? (
        <Row
          icon={GitPullRequest}
          href={view.pullRequest.url}
          title={view.pullRequest.title}
        >
          <span>#{view.pullRequest.number}</span>
          {view.pullRequest.title ? (
            <span className="text-muted-foreground">
              {' · '}
              {view.pullRequest.title}
            </span>
          ) : null}
        </Row>
      ) : null}

      <div className="mt-1.5 border-t border-border/80 pt-1.5">
        <ContextUsage
          used={meter.used}
          limit={meter.limit}
          source={meter.source}
          approximate={meter.approximate}
          layers={meter.layers}
          reserve={meter.reserve}
          windowSource={meter.windowSource}
          {...(activeRun?.runPromptTokens !== undefined
            ? { runPromptTokens: activeRun.runPromptTokens }
            : {})}
          {...(activeRun?.runPromptCap !== undefined
            ? { runPromptCap: activeRun.runPromptCap }
            : {})}
          {...(activeRun?.runUsageEstimated ? { runUsageEstimated: true } : {})}
        />
        {view ? <ChangesBlock view={view} /> : null}
      </div>
      <LiveWork run={activeRun} />
    </aside>
  );
}
