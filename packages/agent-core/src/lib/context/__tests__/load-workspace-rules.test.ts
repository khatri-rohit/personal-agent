import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { loadWorkspaceRules } from '../load-workspace-rules';

describe('loadWorkspaceRules', () => {
  it('gives the prompt the same text from a CRLF checkout as from an LF one', async () => {
    const lf = await mkdtemp(path.join(tmpdir(), 'rules-lf-'));
    const crlf = await mkdtemp(path.join(tmpdir(), 'rules-crlf-'));
    const agents = ['# Law', '', 'Run the tests.', ''];
    const rule = ['---', 'alwaysApply: true', '---', 'Keep it small.', ''];
    try {
      for (const [root, eol] of [
        [lf, '\n'],
        [crlf, '\r\n'],
      ] as const) {
        await writeFile(path.join(root, 'AGENTS.md'), agents.join(eol));
        await mkdir(path.join(root, '.cursor', 'rules'), { recursive: true });
        await writeFile(path.join(root, '.cursor', 'rules', 'style.mdc'), rule.join(eol));
      }
      const fromCrlf = await loadWorkspaceRules(crlf);
      expect(fromCrlf).toEqual(await loadWorkspaceRules(lf));
      expect(fromCrlf.agentsMd).not.toContain('\r');
    } finally {
      await rm(lf, { recursive: true, force: true });
      await rm(crlf, { recursive: true, force: true });
    }
  });
});
