import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createBrowserSession, type BrowserSession } from './browser-session';

const FAKE = path.join(
  process.cwd(),
  'src/lib/browser/__fixtures__/fake-mcp.mjs',
);
const SHOP = 'https://shop.test/';

let dir: string;
let session: BrowserSession;
let isOwnPage: (url: string) => boolean;

function open(token = 'good-token'): BrowserSession {
  return createBrowserSession({
    sites: new Set(),
    isOwnPage: (url) => isOwnPage(url),
    launch: async () => ({
      cli: FAKE,
      args: ['--extension'],
      env: {
        PLAYWRIGHT_MCP_EXTENSION_TOKEN: token,
        FAKE_LOG: path.join(dir, 'calls.log'),
      },
      cwd: dir,
      connectMs: 10_000,
    }),
  });
}

type Call = { name: string; args: object; token: string | null; pid: number };
const calls = (): Call[] =>
  readFileSync(path.join(dir, 'calls.log'), 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line) as Call);

const signal = () => new AbortController().signal;

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'browser-session-'));
  isOwnPage = () => false;
  session = open();
});

afterEach(async () => {
  await session.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('BrowserSession', () => {
  it('returns the page after an action', async () => {
    const result = await session.port.call(
      'browser_navigate',
      { url: SHOP },
      signal(),
    );
    expect(result.failure).toBeNull();
    expect(result.view?.url).toBe(SHOP);
    expect(result.view?.elements.get('e3')).toEqual({
      role: 'button',
      name: 'Dead',
    });
  });

  it('gives the child the token', async () => {
    await session.port.look(signal());
    expect(calls()[0]?.token).toBe('good-token');
  });

  it('never lets a secret value or the typed code through', async () => {
    await session.port.call('browser_navigate', { url: SHOP }, signal());
    const typed = await session.port.call(
      'browser_type',
      { target: 'e2', text: 'Ann' },
      signal(),
    );
    expect(JSON.stringify(typed)).not.toMatch(/s3cret-value|page\.fill/);
    expect(typed.view?.snapshot).toContain('textbox "Name" [ref=e2]: Ann');
    expect(await session.port.isSecretField('e7', signal())).toBe(true);
    expect(await session.port.isSecretField('e2', signal())).toBe(false);
  });

  it('says why an action failed and still shows the page', async () => {
    await session.port.call('browser_navigate', { url: SHOP }, signal());
    const result = await session.port.call(
      'browser_click',
      { target: 'e404' },
      signal(),
    );
    expect(result.failure).toBe('failed');
    expect(result.text).toContain('Ref e404 not found');
    expect(result.view?.url).toBe(SHOP);
  });

  it('closes an alert itself and leaves a question to the model', async () => {
    await session.port.call('browser_navigate', { url: SHOP }, signal());
    const alert = await session.port.call(
      'browser_click',
      { target: 'e4' },
      signal(),
    );
    expect(alert.dialog).toBeNull();
    expect(alert.events).toEqual(['Alert shown by the page: Saved']);
    expect(alert.view).not.toBeNull();

    const confirm = await session.port.call(
      'browser_click',
      { target: 'e5' },
      signal(),
    );
    expect(confirm.dialog).toEqual({
      kind: 'confirm',
      message: 'Delete all?',
      url: SHOP,
    });
  });

  it('does not repeat an action when the helper dies, and connects again', async () => {
    await session.port.call('browser_navigate', { url: SHOP }, signal());
    const lost = await session.port.call(
      'browser_click',
      { target: 'e6' },
      signal(),
    );
    expect(lost.failure).toBe('stopped');
    const next = await session.port.look(signal());
    expect(next.failure).toBeNull();
    expect(next.notes.join(' ')).toContain('connected again');
    const clicks = calls().filter((call) => call.name === 'browser_click');
    expect(clicks).toHaveLength(1);
    expect(new Set(calls().map((call) => call.pid)).size).toBe(2);
  });

  it('asks Chrome once per run when it does not answer', async () => {
    await session.close();
    session = open('wrong-token');
    const first = await session.port.look(signal());
    expect(first.failure).toBe('not_connected');
    expect(first.text).toContain('did not connect');
    await session.port.look(signal());
    expect(calls()).toHaveLength(1);
    session.beginRun();
    await session.port.look(signal());
    expect(calls()).toHaveLength(2);
  });

  it('shows nothing of the own chat page', async () => {
    isOwnPage = (url) => url.startsWith('http://localhost:3333');
    const result = await session.port.call(
      'browser_navigate',
      { url: 'http://localhost:3333/chat/1' },
      signal(),
    );
    expect(result.failure).toBe('own_page');
    expect(result.view).toBeNull();
  });
});
