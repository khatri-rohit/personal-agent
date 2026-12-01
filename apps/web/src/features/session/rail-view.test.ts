import { describe, expect, it } from 'vitest';

import type { SessionTrail, RunChanges } from '@agent/agent-models';

import { buildRailView } from './rail-view';

const CHANGES: RunChanges = { available: false, files: [], notCovered: 'not covered' };

function trail(overrides: Partial<SessionTrail>): SessionTrail {
  return {
    threadId: 't1',
    kind: 'workspace',
    git: { branch: 'main', head: 'abc1234', dirty: 2 },
    changes: CHANGES,
    runs: [],
    ...overrides,
  };
}

describe('buildRailView', () => {
  it('projects a workspace thread with environment and changes', () => {
    const view = buildRailView(
      trail({
        runs: [
          {
            runId: 'r1',
            iterations: 3,
            toolCalls: 5,
            startedAt: '2026-11-30T10:00:00.000Z',
            finishedAt: '2026-11-30T10:01:00.000Z',
          },
        ],
        lastRun: {
          runId: 'r1',
          status: 'completed',
          incomplete: false,
          iterations: 3,
          toolCalls: 5,
          finishedAt: '2026-11-30T10:01:00.000Z',
        },
      }),
    );
    expect(view.kind).toBe('workspace');
    expect(view.environment).toEqual([
      { label: 'Branch', value: 'main' },
      { label: 'Head', value: 'abc1234' },
      { label: 'Dirty files', value: '2 files' },
    ]);
    expect(view.runs).toHaveLength(1);
    expect(view.runs[0]).toMatchObject({ runId: 'r1', status: 'completed' });
    expect(view.changes).toBe(CHANGES);
  });

  it('drops git and changes structurally on a home thread', () => {
    const view = buildRailView(
      trail({ kind: 'home', git: null, changes: CHANGES }),
    );
    expect(view.environment).toBeNull();
    expect(view.changes).toBeNull();
  });

  it('leaves status null when the run is not the last run', () => {
    const view = buildRailView(
      trail({
        runs: [
          {
            runId: 'r1',
            iterations: 1,
            toolCalls: 0,
            startedAt: '2026-11-30T10:00:00.000Z',
            finishedAt: '2026-11-30T10:00:30.000Z',
          },
        ],
        lastRun: {
          runId: 'r2',
          status: 'error',
          incomplete: false,
          iterations: 2,
          toolCalls: 1,
          finishedAt: '2026-11-30T10:02:00.000Z',
        },
      }),
    );
    expect(view.runs[0].status).toBeNull();
    expect(view.lastRun?.runId).toBe('r2');
  });

  it('says detached when the branch is null and counts one dirty file', () => {
    const view = buildRailView(
      trail({ git: { branch: null, head: null, dirty: 1 } }),
    );
    expect(view.environment).toEqual([
      { label: 'Branch', value: 'detached' },
      { label: 'Dirty files', value: '1 file' },
    ]);
  });
});
