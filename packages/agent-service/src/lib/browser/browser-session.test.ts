import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { removeHelperFiles } from './browser-sessions';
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

  it('returns a screenshot as an image, also a whole page that is large', async () => {
    await session.port.call('browser_navigate', { url: SHOP }, signal());
    const shot = await session.port.call('browser_take_screenshot', { scale: 'css' }, signal());
    expect(shot.failure).toBeNull();
    expect(shot.image).toBe('data:image/png;base64,aGVsbG8=');
    // The page comes with it, as with every call.
    expect(shot.view?.url).toBe(SHOP);
    const whole = await session.port.call(
      'browser_take_screenshot',
      { scale: 'css', fullPage: true },
      signal(),
    );
    expect(whole.image).toMatch(/^data:image\/png;base64,/);
    expect(whole.notes.join(' ')).not.toContain('too large');
  });

  it('hides credentials and secret values in a network reply', async () => {
    await session.port.call('browser_navigate', { url: SHOP }, signal());
    const list = await session.port.call('browser_network_requests', { static: false }, signal());
    expect(list.text).toContain('1. [GET] https://shop.test/api/me => [200] OK');
    expect(list.text).toContain('login?password=(hidden)');
    const details = await session.port.call('browser_network_request', { index: 2 }, signal());
    expect(details.text).toContain('authorization: (hidden)');
    expect(details.text).toContain('set-cookie: (hidden)');
    expect(details.text).toContain('content-type: application/json');
    const body = await session.port.call(
      'browser_network_request',
      { index: 2, part: 'request-body' },
      signal(),
    );
    expect(body.text).toContain('"password":"(hidden)"');
    expect(body.text).toContain('"user":"ann"');
    // A value the page named as secret, in a field whose name says nothing.
    expect(body.text).toContain('"memo":"(hidden)"');
    for (const text of [list.text, details.text, body.text]) {
      expect(text).not.toMatch(/hunter2|s3cret-token|s3cret-cookie|s3cret-value/);
    }
  });

  it('sends a drag, a drop and a hover with the arguments the helper takes', async () => {
    await session.port.call('browser_navigate', { url: SHOP }, signal());
    const drag = await session.port.call(
      'browser_drag',
      { startTarget: 'e2', endTarget: 'e3' },
      signal(),
    );
    expect(drag.failure).toBeNull();
    const drop = await session.port.call(
      'browser_drop',
      { target: 'e2', data: { 'text/plain': 'hello' } },
      signal(),
    );
    expect(drop.failure).toBeNull();
    const hover = await session.port.call('browser_hover', { target: 'e3' }, signal());
    expect(hover.failure).toBeNull();
    expect(hover.view?.url).toBe(SHOP);
  });
});

describe('the browser output folder', () => {
  it('loses what the helper wrote, and keeps what the user downloaded', async () => {
    const stamp = '2026-12-13T10-11-12-345Z';
    writeFileSync(path.join(dir, `page-${stamp}.png`), 'png');
    writeFileSync(path.join(dir, `console-${stamp}.log`), 'log');
    writeFileSync(path.join(dir, 'page-bill.png'), 'bill');
    writeFileSync(path.join(dir, 'report.pdf'), 'pdf');
    await removeHelperFiles(dir);
    expect(readdirSync(dir).sort()).toEqual(['page-bill.png', 'report.pdf']);
  });
});
