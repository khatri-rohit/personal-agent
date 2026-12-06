import { describe, expect, it } from 'vitest';

import type { RunChanges, SessionTrail } from '@agent/agent-models';
import { CHECKPOINT_NOT_COVERED, shortenGitRemote } from '@agent/agent-models';

import {
  buildSessionView,
  hasGitIdentity,
  hasLineChanges,
  remoteHref,
  shortenPath,
} from './session-view';

const EMPTY_CHANGES: RunChanges = {
  available: false,
  files: [],
  notCovered: CHECKPOINT_NOT_COVERED,
};

function trail(overrides: Partial<SessionTrail>): SessionTrail {
  return {
    threadId: 't1',
    kind: 'workspace',
    workspace: {
      name: 'agenticbot',
      root: 'D:\\02 Rohit\\Rohit Work\\repos\\agenticbot',
    },
    git: {
      branch: 'features/session-rails',
      head: 'abc1234',
      dirty: 2,
      remote: 'github.com/org/agenticbot',
      added: 16,
      removed: 3,
    },
    pullRequest: {
      number: 22,
      url: 'https://github.com/org/agenticbot/pull/22',
      title: 'Session card',
      added: 16,
      removed: 3,
    },
    changes: EMPTY_CHANGES,
    diff: null,
    ...overrides,
  };
}

describe('shortenPath', () => {
  it('keeps a short path whole', () => {
    expect(shortenPath('D:\\repos\\bot')).toBe('D:\\repos\\bot');
  });

  it('keeps the drive and the folder name on a long path', () => {
    const path =
      'D:\\02 Rohit\\Rohit Work\\repos\\AgenticAIWorkspace\\agenticbot';
    const short = shortenPath(path);
    expect(short.length).toBeLessThanOrEqual(34);
    expect(short.startsWith('D:\\')).toBe(true);
    expect(short.endsWith('agenticbot')).toBe(true);
    expect(short).toContain('…');
  });
});

describe('shortenGitRemote', () => {
  it('strips scheme and .git from https and ssh remotes', () => {
    expect(shortenGitRemote('https://github.com/org/agenticbot.git')).toBe(
      'github.com/org/agenticbot',
    );
    expect(shortenGitRemote('git@github.com:org/agenticbot.git')).toBe(
      'github.com/org/agenticbot',
    );
  });
});

describe('remoteHref', () => {
  it('turns a shortened github remote into https', () => {
    expect(remoteHref('github.com/org/agenticbot')).toBe(
      'https://github.com/org/agenticbot',
    );
  });

  it('leaves a host-less string as text', () => {
    expect(remoteHref('origin')).toBeNull();
  });
});

describe('buildSessionView', () => {
  it('projects workspace identity, remote, branch, PR, and git line totals', () => {
    const view = buildSessionView(
      trail({
        diff: { added: 16, removed: 3, files: 2 },
      }),
    );
    expect(view.workspace?.name).toBe('agenticbot');
    expect(view.workspace?.shortPath).toContain('…');
    expect(view.remote).toBe('github.com/org/agenticbot');
    expect(view.branch).toBe('features/session-rails');
    expect(view.pullRequest?.number).toBe(22);
    expect(view.diff).toEqual({ added: 16, removed: 3, files: 2 });
    expect(hasGitIdentity(view)).toBe(true);
    expect(hasLineChanges(view)).toBe(true);
  });

  it('drops git, PR, and changes structurally on a home thread', () => {
    const view = buildSessionView(
      trail({
        kind: 'home',
        workspace: null,
        git: {
          branch: 'main',
          head: 'abc',
          dirty: 1,
          remote: 'github.com/org/x',
          added: 1,
          removed: 0,
        },
        pullRequest: {
          number: 1,
          url: 'https://example.com',
          title: 'nope',
          added: 1,
          removed: 0,
        },
        diff: { added: 1, removed: 0, files: 1 },
      }),
    );
    expect(view.workspace).toBeNull();
    expect(view.remote).toBeNull();
    expect(view.branch).toBeNull();
    expect(view.pullRequest).toBeNull();
    expect(view.diff).toBeNull();
    expect(hasGitIdentity(view)).toBe(false);
    expect(hasLineChanges(view)).toBe(false);
  });

  it('drops git identity when the folder is not a work tree', () => {
    const view = buildSessionView(
      trail({
        git: null,
        pullRequest: {
          number: 1,
          url: 'https://example.com',
          title: 'nope',
          added: 1,
          removed: 0,
        },
      }),
    );
    expect(view.workspace?.name).toBe('agenticbot');
    expect(view.remote).toBeNull();
    expect(view.branch).toBeNull();
    expect(view.head).toBeNull();
    expect(view.pullRequest).toBeNull();
    expect(hasGitIdentity(view)).toBe(false);
  });

  it('keeps PR line totals when the working tree is clean', () => {
    const view = buildSessionView(
      trail({
        git: {
          branch: 'improvements/ds-transform-2',
          head: 'abc1234',
          dirty: 0,
          remote: 'github.com/org/repo',
          added: 0,
          removed: 0,
        },
        diff: { added: 40, removed: 8, files: 0 },
      }),
    );
    expect(hasGitIdentity(view)).toBe(true);
    expect(view.diff).toEqual({ added: 40, removed: 8, files: 0 });
    expect(hasLineChanges(view)).toBe(true);
  });

  it('drops an empty git diff so the card does not show +0 −0', () => {
    const view = buildSessionView(
      trail({
        git: {
          branch: 'features/session-rails',
          head: 'abc1234',
          dirty: 0,
          remote: 'github.com/org/agenticbot',
          added: 0,
          removed: 0,
        },
        diff: { added: 0, removed: 0, files: 0 },
      }),
    );
    expect(view.diff).toBeNull();
    expect(hasLineChanges(view)).toBe(false);
  });
});
