import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  discoverProofCommands,
  parseProofCatalog,
} from './discover-proof-commands';

describe('parseProofCatalog', () => {
  it('is empty when the folder names nothing', () => {
    expect(parseProofCatalog({})).toEqual({ commands: [], source: '' });
  });

  it('takes backticked commands from AGENTS.md first', () => {
    const catalog = parseProofCatalog({
      agentsMd: 'Verify with `make test` after edits. Lint is `npm run lint`.',
      packageJson: JSON.stringify({ scripts: { test: 'vitest' } }),
    });
    expect(catalog.commands[0]).toBe('make test');
    expect(catalog.source).toBe('agents.md');
    expect(catalog.commands).toContain('npm run lint');
  });

  it('emits npm test from package.json, not an Nx project id', () => {
    const catalog = parseProofCatalog({
      packageJson: JSON.stringify({
        scripts: {
          test: 'nx run @agent/agent-core:test',
          lint: 'eslint .',
          start: 'node server.js',
          dev: 'vite',
        },
      }),
    });
    expect(catalog.commands).toEqual(['npm test', 'npm run lint']);
    expect(catalog.source).toBe('scripts');
    expect(catalog.commands.join(' ')).not.toMatch(/@agent\//);
  });

  it('reads Makefile targets as make <target>', () => {
    const catalog = parseProofCatalog({
      makefile: 'all:\n\techo hi\ntest:\n\tpytest\nlint:\n\truff check\n',
    });
    expect(catalog.commands).toEqual(['make test', 'make lint']);
    expect(catalog.source).toBe('makefile');
  });

  it('falls back to pytest, cargo test, go test when nothing else named a command', () => {
    expect(parseProofCatalog({ pyproject: true }).commands).toEqual(['pytest']);
    expect(parseProofCatalog({ cargoToml: true }).commands).toEqual([
      'cargo test',
    ]);
    expect(parseProofCatalog({ goMod: true }).commands).toEqual([
      'go test ./...',
    ]);
  });

  it('does not add language defaults when scripts already named a check', () => {
    const catalog = parseProofCatalog({
      packageJson: JSON.stringify({ scripts: { test: 'vitest' } }),
      goMod: true,
    });
    expect(catalog.commands).toEqual(['npm test']);
  });

  it('ignores invalid package.json', () => {
    expect(parseProofCatalog({ packageJson: '{ not json' })).toEqual({
      commands: [],
      source: '',
    });
  });
});

describe('discoverProofCommands', () => {
  it('reads a Makefile from disk and does not invent Nx ids', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'proof-'));
    try {
      await writeFile(path.join(root, 'Makefile'), 'test:\n\tpytest\n');
      const catalog = await discoverProofCommands(root);
      expect(catalog).toEqual({ commands: ['make test'], source: 'makefile' });
      expect(catalog.commands.join(' ')).not.toMatch(/@agent\//);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
