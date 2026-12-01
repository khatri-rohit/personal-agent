'use client';

import { useEffect, useMemo, useState, type ReactNode } from 'react';
import type {
  FileChange,
  RunChanges,
  SessionTrail,
} from '@agent/agent-models';
import { fetchSessionTrail } from '@/api/thread-client';
import {
  fetchSkillCatalogs,
  skillRowKey,
  type SkillCatalogItem,
} from '@/api/skills-client';
import type { ChatRunState } from '@/features/conversation/chat-store';
import { getContextAnchor } from '@/features/conversation/context-anchor';
import { selectMeterReading } from '@/features/usage/use-context-meter';
import { ScrollArea } from '@/components/ui/scroll-area';
import {
  formatDuration,
  formatRelativeTime,
} from '@/lib/format-relative-time';
import { formatCount } from '@/lib/utils';
import { buildRailView, type RunRow } from './rail-view';

/** The trail is a cheap projection with a 2s server cache; poll on that scale. */
const TRAIL_POLL_MS = 5_000;
const RAIL_RUNS = 5;
const RAIL_FILES = 6;
const RAIL_SKILLS = 8;

function Section({
  title,
  badge,
  children,
}: {
  title: string;
  badge?: string;
  children: ReactNode;
}) {
  return (
    <section className="space-y-1">
      <div className="flex items-center justify-between gap-2 px-2">
        <p className="type-ui font-medium text-muted-foreground">{title}</p>
        {badge ? (
          <span className="type-caption tabular-nums text-subtle-foreground">
            {badge}
          </span>
        ) : null}
      </div>
      {children}
    </section>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="type-ui flex min-w-0 items-baseline justify-between gap-2 rounded-md px-2 py-1">
      <span className="shrink-0 text-muted-foreground">{label}</span>
      <span className="min-w-0 flex-1 truncate text-right tabular-nums text-foreground">
        {value}
      </span>
    </div>
  );
}

function Empty({ text }: { text: string }) {
  return <p className="type-ui px-2 py-1 text-subtle-foreground">{text}</p>;
}

function RunLine({ run }: { run: RunRow }) {
  return (
    <div className="type-ui flex min-w-0 items-baseline justify-between gap-2 rounded-md px-2 py-1">
      <span className="min-w-0 flex-1 truncate text-muted-foreground">
        {run.status ?? 'run'} · {run.iterations} iter · {run.toolCalls} tools
      </span>
      <span className="type-caption shrink-0 tabular-nums text-subtle-foreground">
        {formatRelativeTime(run.finishedAt)}
      </span>
    </div>
  );
}

function FileChangeRow({ file }: { file: FileChange }) {
  const counts =
    file.added !== undefined || file.removed !== undefined
      ? `+${file.added ?? 0} −${file.removed ?? 0}`
      : file.status;
  return (
    <div className="type-ui flex min-w-0 items-baseline justify-between gap-2 rounded-md px-2 py-1">
      <span
        className="min-w-0 flex-1 truncate text-muted-foreground"
        title={file.path}
      >
        {file.path}
      </span>
      <span className="shrink-0 tabular-nums text-subtle-foreground">
        {counts}
      </span>
    </div>
  );
}

function ChangesSection({ changes }: { changes: RunChanges }) {
  return (
    <Section
      title="Changes"
      badge={changes.available ? String(changes.files.length) : undefined}
    >
      {!changes.available ? (
        <Empty text="No snapshot covers these runs" />
      ) : changes.files.length === 0 ? (
        <Empty text="No files changed" />
      ) : (
        changes.files.slice(0, RAIL_FILES).map((file) => (
          <FileChangeRow key={file.path} file={file} />
        ))
      )}
    </Section>
  );
}

/**
 * The read-only session rail: one poll of `GET /threads/:id/session` plus the
 * live run state the page already holds. Nothing here writes; the composer
 * keeps the draft-cost chip and the queued-message controls.
 */
export function SessionRail({
  threadId,
  activeRun,
}: {
  threadId: string;
  activeRun: ChatRunState | null;
}) {
  const [trail, setTrail] = useState<SessionTrail | null>(null);
  const [skills, setSkills] = useState<SkillCatalogItem[] | null>(null);

  useEffect(() => {
    let cancelled = false;
    let timer = 0;
    const poll = async () => {
      try {
        const next = await fetchSessionTrail(threadId);
        if (!cancelled) setTrail(next);
      } catch {
        // Best-effort rail: a failed poll retries on the next tick.
      }
      if (!cancelled) timer = window.setTimeout(poll, TRAIL_POLL_MS);
    };
    void poll();
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [threadId]);

  useEffect(() => {
    let cancelled = false;
    void fetchSkillCatalogs(threadId)
      .then((catalogs) => {
        if (cancelled) return;
        setSkills(
          [...catalogs.builtin, ...catalogs.user, ...catalogs.workspace].filter(
            (skill) => !skill.issue,
          ),
        );
      })
      .catch(() => {
        if (!cancelled) setSkills([]);
      });
    return () => {
      cancelled = true;
    };
  }, [threadId]);

  const view = useMemo(() => (trail ? buildRailView(trail) : null), [trail]);

  // Occupancy without a second useContextMeter: the live run's measured
  // usage when there is one, else the persisted anchor. Draft cost stays
  // with the composer.
  const meter = selectMeterReading({
    liveRun: activeRun,
    anchor: activeRun ? null : getContextAnchor(threadId),
    estimate: null,
    contextLimit: null,
    composerTokens: 0,
    streamingTokens: 0,
  });

  const runningSubagents =
    activeRun?.subagentActivity.filter((item) => item.status === 'running') ??
    [];
  const elapsed =
    activeRun?.runStartedAt &&
    Number.isFinite(Date.parse(activeRun.runStartedAt))
      ? formatDuration(Math.max(0, Date.now() - Date.parse(activeRun.runStartedAt)))
      : null;

  return (
    <aside
      aria-label="Session"
      className="flex h-full min-h-0 w-full min-w-0 flex-col bg-sidebar text-sidebar-foreground"
    >
      <div className="flex shrink-0 items-center justify-between gap-2 px-3 pt-3 pb-1">
        <p className="type-ui text-sm font-semibold tracking-tight">Session</p>
        <span className="type-caption text-subtle-foreground">Ctrl/⌘ J</span>
      </div>
      <ScrollArea className="min-h-0 flex-1 px-2">
        <div className="space-y-4 pb-3">
          {view ? (
            <>
              {view.environment ? (
                <Section title="Environment">
                  {view.environment.map((row) => (
                    <Row key={row.label} label={row.label} value={row.value} />
                  ))}
                </Section>
              ) : null}

              <Section title="Context">
                <Row
                  label="Tokens"
                  value={`${formatCount(meter.used)} / ${
                    meter.limit ? formatCount(meter.limit) : '—'
                  }`}
                />
                <Row label="Source" value={meter.source} />
              </Section>

              <Section title="Active">
                {activeRun ? (
                  <>
                    <Row label="Run" value={activeRun.status} />
                    {elapsed ? <Row label="Elapsed" value={elapsed} /> : null}
                    {activeRun.subagentActivity.length > 0 ? (
                      <Row
                        label="Sub-agents"
                        value={`${runningSubagents.length} running`}
                      />
                    ) : null}
                  </>
                ) : (
                  <Row label="Run" value="idle" />
                )}
              </Section>

              <Section title="Runs" badge={String(view.runs.length)}>
                {view.runs.length === 0 ? (
                  <Empty text="No runs yet" />
                ) : (
                  view.runs
                    .slice(-RAIL_RUNS)
                    .reverse()
                    .map((run) => <RunLine key={run.runId} run={run} />)
                )}
              </Section>

              {view.changes ? <ChangesSection changes={view.changes} /> : null}

              <Section
                title="Skills"
                badge={skills ? String(skills.length) : undefined}
              >
                {skills === null ? (
                  <Empty text="Loading…" />
                ) : skills.length === 0 ? (
                  <Empty text="No skills" />
                ) : (
                  skills.slice(0, RAIL_SKILLS).map((skill) => (
                    <div
                      key={skillRowKey(skill)}
                      className="type-ui truncate rounded-md px-2 py-1 text-muted-foreground"
                      title={skill.description}
                    >
                      {skill.name}
                    </div>
                  ))
                )}
              </Section>
            </>
          ) : (
            <Empty text="Loading session…" />
          )}
        </div>
      </ScrollArea>
    </aside>
  );
}
