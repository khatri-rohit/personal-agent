import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { RESTORE_FILES_MAX } from '@agent/agent-models';
import { describe, expect, it } from 'vitest';

import { fitRestoredFiles, readRestoredFiles, restoredFilesSection, withoutRestoredFiles } from './restore-files';

describe('files put back at compaction', () => {
  it('takes the newest edits first, clips the last one at a line end, and returns newest last', () => {
    const read = [
      { path: 'old.ts', content: 'o'.repeat(4_000) },
      { path: 'mid.ts', content: `${'m'.repeat(1_000)}\n${'m'.repeat(1_000)}` },
      { path: 'new.ts', content: 'n'.repeat(2_000) },
    ];
    // 800 tokens = 3,200 chars: new.ts whole, mid.ts clipped, old.ts left out.
    const files = fitRestoredFiles(read, 800);
    expect(files.map((file) => file.path)).toEqual(['mid.ts', 'new.ts']);
    expect(files[0]?.clipped).toBe(true);
    expect(files[0]?.content).toBe('m'.repeat(1_000));
    expect(files[1]?.clipped).toBeUndefined();
  });

  it(`puts back at most ${RESTORE_FILES_MAX} files, and none on a budget too small for one`, () => {
    const read = Array.from({ length: 9 }, (_, i) => ({ path: `f${i}.ts`, content: 'x' }));
    expect(fitRestoredFiles(read, 10_000)).toHaveLength(RESTORE_FILES_MAX);
    expect(fitRestoredFiles(read, 100)).toEqual([]);
  });

  it('reads only inside the workspace and skips binary files', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'restore-'));
    await writeFile(path.join(root, 'a.ts'), 'export const a = 1;\n');
    await writeFile(path.join(root, 'b.bin'), Buffer.from([0, 1, 2]));
    const files = await readRestoredFiles(root, ['../outside.ts', 'b.bin', 'a.ts', 'gone.ts'], 5_000);
    expect(files).toEqual([{ path: 'a.ts', content: 'export const a = 1;\n' }]);
    expect(await readRestoredFiles(undefined, ['a.ts'], 5_000)).toEqual([]);
  });

  it('fences a file so its own backticks cannot close the block, and the next compaction strips the section', () => {
    const section = restoredFilesSection([{ path: 'doc.md', content: 'see ```code```' }]);
    expect(section).toContain('````\nsee ```code```\n````');
    const recap = `(compacted progress)\nsummary text\n\n${section}`;
    expect(withoutRestoredFiles(recap)).toBe('(compacted progress)\nsummary text');
    expect(withoutRestoredFiles('no files here')).toBe('no files here');
  });
});
