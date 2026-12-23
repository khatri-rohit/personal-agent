import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  discoverProofCommands,
  parseProofCatalog,
} from '../discover-proof-commands';

describe('parseProofCatalog', () => {
  it('is empty when the folder names nothing', () => {
    expect(parseProofCatalog({})).toEqual({ commands: [], source: '' });
  });

  it('emits test and lint scripts only, not build, dev or start', () => {
    const catalog = parseProofCatalog({
      packageJson: JSON.stringify({
        scripts: {
          test: 'nx run @agent/agent-core:test',
          lint: 'eslint .',
          build: 'tsc',
          start: 'node server.js',
          dev: 'vite',
        },
      }),
    });
    expect(catalog.commands).toEqual(['npm test', 'npm run lint']);
    expect(catalog.source).toBe('package.json');
    expect(catalog.commands.join(' ')).not.toMatch(/@agent\//);
  });

  it('reads Makefile targets as make <target>', () => {
    const catalog = parseProofCatalog({
      makefile: 'all:\n\techo hi\ntest:\n\tpytest\nlint:\n\truff check\n',
    });
    expect(catalog.commands).toEqual(['make test', 'make lint']);
    expect(catalog.source).toBe('Makefile');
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
  it('does not read commands from AGENTS.md prose', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'proof-'));
    try {
      await writeFile(path.join(root, 'AGENTS.md'), 'Run `npm install`, then `npm run dev`.');
      expect(await discoverProofCommands(root)).toEqual({ commands: [], source: '' });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('reads a Makefile from disk and does not invent Nx ids', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'proof-'));
    try {
      await writeFile(path.join(root, 'Makefile'), 'test:\n\tpytest\n');
      const catalog = await discoverProofCommands(root);
      expect(catalog).toEqual({ commands: ['make test'], source: 'Makefile' });
      expect(catalog.commands.join(' ')).not.toMatch(/@agent\//);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
