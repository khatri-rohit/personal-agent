import { describe, expect, it } from 'vitest';
import type { WorkspaceFileEntry } from '@agent/agent-models';

import {
  buildFileTree,
  flattenVisibleTree,
  parentPath,
  rankFileHits,
} from '../file-mention';

const files: WorkspaceFileEntry[] = [
  { path: 'apps', name: 'apps', kind: 'folder' },
  { path: 'apps/agent', name: 'agent', kind: 'folder' },
  { path: 'apps/agent/src', name: 'src', kind: 'folder' },
  { path: 'apps/agent/src/update.ts', name: 'update.ts', kind: 'file' },
  { path: 'apps/agent/src/main.ts', name: 'main.ts', kind: 'file' },
  {
    path: 'apps/agent/src/update.test.ts',
    name: 'update.test.ts',
    kind: 'file',
  },
];

describe('rankFileHits', () => {
  it('ranks basename prefix above a path substring', () => {
    const hits = rankFileHits(files, 'update');
    expect(hits.map((entry) => entry.name)).toEqual([
      'update.ts',
      'update.test.ts',
    ]);
    expect(rankFileHits(files, 'UPDATE.TS')[0]?.path).toBe(
      'apps/agent/src/update.ts',
    );
  });

  it('matches a path with spaces and yields nothing for an empty query', () => {
    const spaced: WorkspaceFileEntry[] = [
      {
        path: 'docs/my file.ts',
        name: 'my file.ts',
        kind: 'file',
      },
    ];
    expect(rankFileHits(spaced, 'my').map((entry) => entry.path)).toEqual([
      'docs/my file.ts',
    ]);
    expect(rankFileHits(files, '   ')).toEqual([]);
  });
});

describe('buildFileTree', () => {
  it('nests files under folders and flattens only expanded branches', () => {
    const tree = buildFileTree(files);
    expect(tree).toHaveLength(1);
    expect(tree[0]?.name).toBe('apps');
    const expanded = new Set(['apps', 'apps/agent', 'apps/agent/src']);
    const visible = flattenVisibleTree(tree, expanded);
    expect(visible.map((row) => row.node.name)).toEqual([
      'apps',
      'agent',
      'src',
      'main.ts',
      'update.test.ts',
      'update.ts',
    ]);
    expect(parentPath('apps/agent/src/update.ts')).toBe('apps/agent/src');
  });
});
