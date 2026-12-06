'use client';

import { useEffect, useMemo, useState, type ReactNode } from 'react';
import type { FileChange, SessionTrail } from '@agent/agent-models';
import { fetchSessionTrail } from '@/api/thread-client';
import type { ChatRunState } from '@/features/conversation/chat-store';
import { getContextAnchor } from '@/features/conversation/context-anchor';
import { ContextUsage } from '@/features/usage/context-usage';
import { selectMeterReading } from '@/features/usage/use-context-meter';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import { formatCount } from '@/lib/utils';
import type { LucideIcon } from 'lucide-react';
import {
  Folder,
  GitBranch,
  GitPullRequest,
  House,
  Link2,
  SquarePlus,
} from 'lucide-react';
import { buildSessionView, remoteHref, type SessionView } from './session-view';

/** The trail is a cheap projection with a 2s server cache; poll on that scale. */
const TRAIL_POLL_MS = 5_000;
const CARD_FILES = 8;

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

function ChangesRow({ view }: { view: SessionView }) {
  if (!view.diff) return null;
  const { added, removed, files } = view.diff;
  const line = (
    <>
      <SquarePlus
        className="size-4 shrink-0 text-muted-foreground"
        aria-hidden
      />
      <DiffCounts added={added} removed={removed} />
    </>
  );

  return (
    <div className="pt-2">
      <Section title="Changes" />
      {view.files.length === 0 ? (
        <div className={ROW}>{line}</div>
      ) : (
        <Popover>
          <PopoverTrigger asChild>
            <button
              type="button"
              className={`${ROW} text-foreground hover:bg-accent/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/50`}
            >
              {line}
            </button>
          </PopoverTrigger>
          <PopoverContent align="end" side="bottom" className="w-72 p-2.5">
            <p className="mb-2 text-foreground">
              <span className="font-medium">{formatCount(files)} files</span>
              <span className="ml-2">
                <DiffCounts added={added} removed={removed} />
              </span>
            </p>
            <div className="type-ui space-y-1">
              {view.files.slice(0, CARD_FILES).map((file) => (
                <FileRow key={file.path} file={file} />
              ))}
              {view.files.length > CARD_FILES ? (
                <p className="text-muted-foreground">
                  {view.files.length - CARD_FILES} more
                </p>
              ) : null}
            </div>
          </PopoverContent>
        </Popover>
      )}
    </div>
  );
}

/**
 * Always-on session HUD. Same facts as a Cursor Environment panel, as a
 * floating card: icon rows, short path, branch / PR, context dropdown,
 * GitHub-style +/−. Read-only. Composer keeps draft cost.
 */
export function SessionCard({
  threadId,
  activeRun,
  kind,
}: {
  threadId: string;
  activeRun: ChatRunState | null;
  kind: 'home' | 'workspace';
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

  const meter = selectMeterReading({
    liveRun: activeRun,
    anchor: activeRun ? null : getContextAnchor(threadId),
    estimate: null,
    contextLimit: null,
    composerTokens: 0,
    streamingTokens: 0,
  });

  const remoteUrl = view?.remote ? remoteHref(view.remote) : null;
  const branchLabel =
    view?.branch ?? (view?.head ? `detached ${view.head}` : null);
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
      {view?.remote ? (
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
      {view?.pullRequest ? (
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
        {view ? <ChangesRow view={view} /> : null}
      </div>
    </aside>
  );
}
