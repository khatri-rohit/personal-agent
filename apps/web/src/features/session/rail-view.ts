import type {
  GitState,
  RunChanges,
  SessionTrail,
  ThreadLastRun,
  TrailRun,
} from '@agent/agent-models';

/** One line of the rail's Environment section. */
export type EnvironmentRow = { label: string; value: string };

/** A Runs-section row: ledger facts plus the last-run status when it matches. */
export type RunRow = {
  runId: string;
  iterations: number;
  toolCalls: number;
  startedAt: string;
  finishedAt: string;
  status: ThreadLastRun['status'] | null;
};

/** The rail's whole read model, derived per render. Nothing stored. */
export type RailView = {
  threadId: string;
  kind: 'home' | 'workspace';
  environment: EnvironmentRow[] | null;
  runs: RunRow[];
  changes: RunChanges | null;
  lastRun: ThreadLastRun | null;
};

function environmentRows(git: GitState): EnvironmentRow[] {
  return [
    { label: 'Branch', value: git.branch ?? 'detached' },
    ...(git.head ? [{ label: 'Head', value: git.head }] : []),
    {
      label: 'Dirty files',
      value: git.dirty === 1 ? '1 file' : `${git.dirty} files`,
    },
  ];
}

function runRow(run: TrailRun, lastRun: ThreadLastRun | null): RunRow {
  return {
    runId: run.runId,
    iterations: run.iterations,
    toolCalls: run.toolCalls,
    startedAt: run.startedAt,
    finishedAt: run.finishedAt,
    status: lastRun?.runId === run.runId ? lastRun.status : null,
  };
}

/**
 * Pure projection of the fetched trail into the rail's sections. `kind`
 * decides at the boundary: home threads get no environment and no changes,
 * structurally — rows never branch on git facts.
 */
export function buildRailView(trail: SessionTrail): RailView {
  const lastRun = trail.lastRun ?? null;
  const runs = trail.runs.map((run) => runRow(run, lastRun));
  return {
    threadId: trail.threadId,
    kind: trail.kind,
    environment: trail.kind === 'workspace' && trail.git
      ? environmentRows(trail.git)
      : null,
    runs,
    changes: trail.kind === 'workspace' ? trail.changes : null,
    lastRun,
  };
}
