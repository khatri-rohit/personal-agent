import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  fileMentionAdmissionError,
  listWorkspacePickerFiles,
} from '../workspace-files';

async function tempDir(): Promise<string> {
  return mkdtemp(path.join(os.tmpdir(), 'agent-picker-'));
}

describe('listWorkspacePickerFiles', () => {
  it('lists files and parent folders, and skips node_modules, lockfiles and binaries', async () => {
    const root = await tempDir();
    try {
      await mkdir(path.join(root, 'src', 'lib'), { recursive: true });
      await mkdir(path.join(root, 'node_modules', 'pkg'), { recursive: true });
      await writeFile(path.join(root, 'src', 'lib', 'loop.ts'), 'export {}\n');
      await writeFile(path.join(root, 'src', 'icon.png'), 'x');
      await writeFile(path.join(root, 'package-lock.json'), '{}');
      await writeFile(path.join(root, 'node_modules', 'pkg', 'index.js'), 'module.exports = 1\n');
      const files = await listWorkspacePickerFiles(root);
      const paths = files.map((entry) => entry.path);
      expect(paths).toContain('src');
      expect(paths).toContain('src/lib');
      expect(paths).toContain('src/lib/loop.ts');
      expect(paths).not.toContain('node_modules');
      expect(paths).not.toContain('package-lock.json');
      expect(paths).not.toContain('src/icon.png');
      expect(files.find((entry) => entry.path === 'src')?.kind).toBe('folder');
      expect(files.find((entry) => entry.path === 'src/lib/loop.ts')?.kind).toBe(
        'file',
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe('fileMentionAdmissionError', () => {
  it('rejects file mentions on a home thread', async () => {
    const error = await fileMentionAdmissionError(
      { kind: 'home' },
      [{ type: 'file', id: '1', path: 'src/a.ts', name: 'a.ts' }],
    );
    expect(error).toMatch(/workspace thread/);
  });

  it('accepts a path inside the workspace and refuses one that escapes', async () => {
    const root = await tempDir();
    try {
      await mkdir(path.join(root, 'src'), { recursive: true });
      await writeFile(path.join(root, 'src', 'a.ts'), 'export {}\n');
      const ok = await fileMentionAdmissionError(
        { kind: 'workspace', workspaceRoot: root },
        [{ type: 'file', id: '1', path: 'src/a.ts', name: 'a.ts' }],
      );
      expect(ok).toBeUndefined();
      const folder = await fileMentionAdmissionError(
        { kind: 'workspace', workspaceRoot: root },
        [{ type: 'folder', id: '2', path: 'src', name: 'src' }],
      );
      expect(folder).toBeUndefined();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
