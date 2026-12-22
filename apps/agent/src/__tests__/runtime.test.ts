/**
 * Pins how settings and the agent home resolve. The first four cases are what
 * the app did when it searched for the repo's `.env` and moved there (recorded
 * 2026-12-06 with that build); development must keep opening the same home.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { loadConfig, resolveHome } from '@agent/agent-service';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { devEnvVariables, resolveInstall, takeDevEnv } from '../runtime';

let repo: string;
let userHome: string;

beforeEach(() => {
  repo = mkdtempSync(path.join(os.tmpdir(), 'agent-runtime-'));
  userHome = path.join(repo, 'user');
  mkdirSync(userHome);
});
afterEach(() => rmSync(repo, { recursive: true, force: true }));

const envFile = () => path.join(repo, '.env');

function homeFor(env: Record<string, string | undefined>, devEnv: boolean): string {
  const all = devEnv ? { ...env, ...devEnvVariables(envFile(), env) } : env;
  return resolveHome(loadConfig(all, userHome));
}

describe('the home a development start opens', () => {
  it('resolves a relative AGENT_HOME from the env file, not the cwd', () => {
    writeFileSync(envFile(), 'AGENT_HOME=.local/personal-assistant\n');
    expect(homeFor({}, true)).toBe(path.join(repo, '.local', 'personal-assistant'));
  });

  it('prefers .env.local over .env', () => {
    writeFileSync(envFile(), 'AGENT_HOME=.local/a\n');
    writeFileSync(path.join(repo, '.env.local'), 'AGENT_HOME=.local/b\n');
    expect(homeFor({}, true)).toBe(path.join(repo, '.local', 'b'));
  });

  it('prefers a set variable, and resolves a relative one from the env file too (a parent that loaded .env passes it on that way)', () => {
    writeFileSync(envFile(), 'AGENT_HOME=.local/a\nOLLAMA_BASE_URL=http://file\n');
    expect(homeFor({ AGENT_HOME: '.local/a' }, true)).toBe(path.join(repo, '.local', 'a'));
    expect(homeFor({ AGENT_HOME: path.join(repo, 'abs') }, true)).toBe(path.join(repo, 'abs'));
    expect(devEnvVariables(envFile(), { OLLAMA_BASE_URL: 'http://set' })).not.toHaveProperty('OLLAMA_BASE_URL');
  });

  it('falls back to the default home', () => {
    expect(homeFor({}, true)).toBe(path.join(userHome, '.local', 'personal-assistant'));
  });
});

describe('the home an installed start opens', () => {
  it('ignores every .env file', () => {
    writeFileSync(envFile(), 'AGENT_HOME=.local/a\n');
    expect(homeFor({}, false)).toBe(path.join(userHome, '.local', 'personal-assistant'));
  });

  it('uses the legacy home only when it is the one that exists', () => {
    mkdirSync(path.join(userHome, '.local', 'agent'), { recursive: true });
    expect(homeFor({}, false)).toBe(path.join(userHome, '.local', 'agent'));
  });
});

describe('takeDevEnv', () => {
  it('is read only before the command, and removed', () => {
    expect(takeDevEnv(['--dev-env', '.env', 'run', 'hello'])).toEqual({ file: '.env', rest: ['run', 'hello'] });
    expect(takeDevEnv(['--dev-env=.env', 'web'])).toEqual({ file: '.env', rest: ['web'] });
    expect(takeDevEnv(['run', '--dev-env', '.env'])).toEqual({ file: null, rest: ['run', '--dev-env', '.env'] });
  });
});

describe('resolveInstall', () => {
  it('finds what ships next to the bundle, and nothing else', () => {
    expect(resolveInstall(repo)).toMatchObject({ skillsDir: null, build: null });
    mkdirSync(path.join(repo, 'skills'));
    writeFileSync(path.join(repo, 'build.json'), JSON.stringify({ version: '1.2.3', sha: 'a'.repeat(40), dirty: null }));
    expect(resolveInstall(repo)).toMatchObject({
      skillsDir: path.join(repo, 'skills'),
      build: { version: '1.2.3', harness: { sha: 'a'.repeat(40), dirty: null } },
    });
  });
});
