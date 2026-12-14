import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { listTools } from '@agent/agent-core';
import { isBrowserToolName } from '@agent/agent-models';

import { BrowserSessions } from './browser-sessions';
import { BROWSER_HELPER, BrowserSetup, browserTokenFrom } from './browser-setup';
import { EXTENSION_ID, profilesWithExtension } from './browser-profiles';

const fromPackage = createRequire(path.join(process.cwd(), 'package.json'));

let home: string;
beforeEach(() => {
  home = mkdtempSync(path.join(tmpdir(), 'browser-setup-'));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const saveToken = (token: string) =>
  writeFileSync(
    path.join(home, 'browser.json'),
    JSON.stringify({
      token,
      profile: { browser: 'chrome', directory: 'Profile 8' },
    }),
  );

describe('the real helper', () => {
  it('is the version that setup installs', () => {
    const { version } = fromPackage('@playwright/mcp/package.json') as {
      version: string;
    };
    expect(version).toBe(BROWSER_HELPER.version);
  });

  // Starts the helper and reads its tool list. No browser opens.
  it('takes every argument our tools send', async () => {
    const cli = path.join(
      path.dirname(fromPackage.resolve('@playwright/mcp/package.json')),
      'cli.js',
    );
    const client = new Client({ name: 'contract', version: '1.0.0' });
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        // As setup starts it: the highlight tools need the devtools capability.
        args: [cli, '--extension', '--caps=devtools'],
        cwd: home,
        stderr: 'ignore',
      }),
    );
    try {
      const { tools } = await client.listTools();
      const theirs = new Map(tools.map((tool) => [tool.name, tool.inputSchema]));
      for (const { definition } of listTools()) {
        const { name, parameters } = definition.function;
        if (!isBrowserToolName(name)) continue;
        const schema = theirs.get(name);
        expect(schema, name).toBeDefined();
        const ours = parameters as { properties: object; required?: string[] };
        const known = Object.keys(schema?.properties ?? {});
        expect(known, name).toEqual(
          expect.arrayContaining(Object.keys(ours.properties)),
        );
        // These have a default that our tool fills in.
        const filledIn = ['level', 'scale', 'static'];
        const needed = (schema?.required ?? []).filter(
          (key) => !filledIn.includes(key),
        );
        expect(ours.required ?? [], name).toEqual(
          expect.arrayContaining(needed),
        );
      }
      // What the session calls itself.
      for (const name of ['browser_evaluate', 'browser_file_upload']) {
        expect(theirs.has(name), name).toBe(true);
      }
    } finally {
      await client.close();
    }
  }, 30_000);
});

describe('browser profiles', () => {
  it('finds the ones that have the extension, by the name the user sees', () => {
    mkdirSync(path.join(home, 'Default'), { recursive: true });
    mkdirSync(path.join(home, 'Profile 8', 'Extensions', EXTENSION_ID), {
      recursive: true,
    });
    writeFileSync(
      path.join(home, 'Local State'),
      JSON.stringify({
        profile: {
          last_used: 'Profile 8',
          info_cache: { 'Profile 8': { name: 'Work' } },
        },
      }),
    );
    expect(profilesWithExtension('chrome', home)).toEqual([
      {
        browser: 'chrome',
        directory: 'Profile 8',
        name: 'Work',
        lastUsed: true,
        problem: null,
      },
    ]);
    expect(profilesWithExtension('chrome', path.join(home, 'none'))).toEqual([]);
  });
});

describe('the extension in a profile', () => {
  it.each([
    ['works', { disable_reasons: [], manifest: { version: '0.7.0' } }, null],
    ['works when newer', { manifest: { version: '0.10.1' } }, null],
    ['is turned off', { disable_reasons: [1], manifest: { version: '0.7.0' } }, 'turned_off'],
    ['is too old', { manifest: { version: '0.6.2' } }, 'too_old'],
  ])('%s', (_what, record, problem) => {
    const profile = path.join(home, 'Default');
    mkdirSync(path.join(profile, 'Extensions', EXTENSION_ID), {
      recursive: true,
    });
    writeFileSync(
      path.join(profile, 'Secure Preferences'),
      JSON.stringify({ extensions: { settings: { [EXTENSION_ID]: record } } }),
    );
    expect(profilesWithExtension('chrome', home)[0]?.problem).toBe(problem);
  });
});

describe('BrowserSetup', () => {
  it('reads a token alone or as the extension shows it', () => {
    expect(browserTokenFrom('  abcdefgh12 \n')).toBe('abcdefgh12');
    expect(
      browserTokenFrom('PLAYWRIGHT_MCP_EXTENSION_TOKEN=abcdefgh12'),
    ).toBe('abcdefgh12');
    expect(browserTokenFrom('"abcdefgh12"')).toBe('abcdefgh12');
    expect(
      browserTokenFrom('"PLAYWRIGHT_MCP_EXTENSION_TOKEN": "abcdefgh12",'),
    ).toBe('abcdefgh12');
    // A token can end in padding.
    expect(browserTokenFrom('ABCDEFGH12==')).toBe('ABCDEFGH12==');
    expect(browserTokenFrom('OTHER_TOKEN=abcdefgh12')).toBeNull();
    expect(browserTokenFrom('two words here')).toBeNull();
    expect(browserTokenFrom('')).toBeNull();
  });

  it('starts nothing without a token', async () => {
    const setup = new BrowserSetup(home);
    expect(setup.ready()).toBe(false);
    expect(
      await setup.launch({ sessionName: 's', outputDir: home }),
    ).toMatchObject({ failure: 'not_set_up' });
  });

  it('gives the token to the child only, never as an argument', async () => {
    saveToken('abcdefgh12');
    const launch = await new BrowserSetup(home).launch({
      sessionName: 'Personal Assistant 1234',
      outputDir: home,
    });
    if ('failure' in launch) throw new Error('expected a launch');
    expect(Object.values(launch.env)).toEqual(['abcdefgh12']);
    expect(launch.args.join(' ')).not.toContain('abcdefgh12');
    expect(launch.args).toEqual(
      expect.arrayContaining([
        '--extension',
        '--resume-session',
        '--no-webmcp',
        '--caps=devtools',
      ]),
    );
    // The extension is not always in `Default`, where the helper looks by itself.
    expect(launch.args[launch.args.indexOf('--profile-dir-name') + 1]).toBe(
      'Profile 8',
    );
  });

  it('forgets the token and the helper, and keeps downloads', async () => {
    saveToken('abcdefgh12');
    const download = path.join(home, 'browser', 'output', 't1');
    mkdirSync(path.join(home, 'browser', 'helper-0.0.1'), { recursive: true });
    mkdirSync(download, { recursive: true });
    writeFileSync(path.join(download, 'bill.pdf'), 'x');
    const setup = new BrowserSetup(home);
    expect(await setup.remove()).toEqual({ inUse: false });
    expect(setup.token()).toBeNull();
    expect(existsSync(path.join(download, 'bill.pdf'))).toBe(true);
  });
});

describe('BrowserSessions', () => {
  it('keeps one connection per thread between runs, and a new one for a new token', () => {
    saveToken('abcdefgh12');
    const sessions = new BrowserSessions(new BrowserSetup(home));
    const first = sessions.borrow('thread-1');
    first.release();
    const second = sessions.borrow('thread-1');
    expect(second.port).toBe(first.port);
    expect(sessions.borrow('thread-2').port).not.toBe(first.port);
    saveToken('other-token');
    expect(sessions.borrow('thread-1').port).not.toBe(first.port);
  });

  it('remembers allowed sites per thread', () => {
    saveToken('abcdefgh12');
    const sessions = new BrowserSessions(new BrowserSetup(home));
    sessions.borrow('thread-1').port.allowSite('https://shop.test');
    saveToken('other-token');
    expect(
      sessions.borrow('thread-1').port.siteAllowed('https://shop.test'),
    ).toBe(true);
    expect(
      sessions.borrow('thread-2').port.siteAllowed('https://shop.test'),
    ).toBe(false);
  });

  it('knows the own chat page by every name', () => {
    const sessions = new BrowserSessions(new BrowserSetup(home));
    const { port } = sessions.borrow('thread-1');
    sessions.setOwnAddress({
      port: 3333,
      origins: ['http://localhost:4200'],
      hosts: ['pa.example'],
    });
    for (const url of [
      'http://localhost:3333/',
      'http://127.0.0.1:3333/chat/1',
      'http://[::1]:3333/',
      'http://my-computer:3333/',
      'http://localhost:4200/',
      'https://pa.example/',
    ]) {
      expect(port.isOwnPage(url), url).toBe(true);
    }
    expect(port.isOwnPage('http://localhost:3000/')).toBe(false);
  });
});
