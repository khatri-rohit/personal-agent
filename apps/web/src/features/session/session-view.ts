import type {
  DiffOverview,
  FileChange,
  PullRequestRef,
  SessionTrail,
} from '@agent/agent-models';

/** The card's read model: identity + work that actually exists. */
export type SessionView = {
  kind: 'home' | 'workspace';
  workspace: { name: string; root: string; shortPath: string } | null;
  remote: string | null;
  branch: string | null;
  head: string | null;
  dirty: number;
  pullRequest: PullRequestRef | null;
  diff: DiffOverview | null;
  files: FileChange[];
};

const PATH_MAX = 34;
const PATH_TAIL = 14;

/** Middle-ellipsis so a long Windows path still shows the drive and the folder. */
export function shortenPath(path: string, max = PATH_MAX): string {
  if (path.length <= max) return path;
  const tail = Math.min(PATH_TAIL, Math.floor((max - 1) / 2));
  const head = max - tail - 1;
  if (head < 4) return `…${path.slice(-(max - 1))}`;
  return `${path.slice(0, head)}…${path.slice(-tail)}`;
}

/**
 * Git identity for the HUD. A folder that is not a work tree has none of
 * these — absence is omission, not a zeroed row.
 */
export function hasGitIdentity(view: SessionView): boolean {
  return Boolean(view.remote || view.branch || view.head);
}

/**
 * Thread checkpoint work. An empty +0/−0 is not a change: hide the section.
 */
export function hasFileChanges(view: SessionView): boolean {
  return view.files.length > 0 && (view.diff?.files ?? 0) > 0;
}

/**
 * Pure projection of the session payload into the card. Home threads have
 * no workspace, git, PR, or diff — structurally, not by hiding rows. A
 * workspace that is not a git repo keeps the folder and drops git identity.
 * Empty checkpoint diffs stay off the view.
 */
export function buildSessionView(trail: SessionTrail): SessionView {
  const git = trail.kind === 'workspace' ? trail.git : null;
  const files =
    trail.kind === 'workspace' && trail.changes.available
      ? trail.changes.files
      : [];
  const diff =
    trail.kind === 'workspace' &&
    trail.diff &&
    trail.diff.files > 0 &&
    files.length > 0
      ? trail.diff
      : null;
  return {
    kind: trail.kind,
    workspace:
      trail.kind === 'workspace' && trail.workspace
        ? {
            name: trail.workspace.name,
            root: trail.workspace.root,
            shortPath: shortenPath(trail.workspace.root),
          }
        : null,
    remote: git?.remote ?? null,
    branch: git?.branch ?? null,
    head: git?.head ?? null,
    dirty: git?.dirty ?? 0,
    pullRequest: trail.kind === 'workspace' && git ? trail.pullRequest : null,
    diff,
    files: diff ? files : [],
  };
}

/** `github.com/org/repo` → browsable https URL. Unrecognised shapes stay text. */
export function remoteHref(remote: string): string | null {
  if (/^https?:\/\//i.test(remote)) return remote;
  if (/^[a-z0-9.-]+\.[a-z]{2,}\//i.test(remote)) return `https://${remote}`;
  return null;
}
