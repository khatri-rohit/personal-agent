import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { BROWSER_NOT_CONNECTED } from '@agent/agent-models';

import { createBrowserSession } from './browser-session';

const fakeCli = join(
  process.cwd(),
  'src/lib/browser/__fixtures__/fake-mcp.mjs',
);

describe('BrowserSession', () => {
  it('returns not-connected when the helper is missing', async () => {
    const session = createBrowserSession({
      cliPath: join(fakeCli, 'missing.mjs'),
    });
    const signal = new AbortController().signal;
    expect(await session.call('browser_snapshot', {}, signal)).toBe(
      BROWSER_NOT_CONNECTED,
    );
    await session.close();
  });

  it('refuses names outside the allowlist', async () => {
    const session = createBrowserSession({ cliPath: fakeCli });
    const signal = new AbortController().signal;
    expect(await session.call('browser_evaluate', {}, signal)).toMatch(
      /not allowed/,
    );
    await session.close();
  });

  it('calls an allowlisted tool over stdio MCP and closes the child', async () => {
    const session = createBrowserSession({ cliPath: fakeCli });
    const signal = new AbortController().signal;
    expect(await session.call('browser_snapshot', {}, signal)).toBe(
      'called:browser_snapshot',
    );
    await session.close();
    expect(await session.call('browser_snapshot', {}, signal)).toBe(
      BROWSER_NOT_CONNECTED,
    );
  });
});
