import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

import { commandEnv } from '@agent/agent-core';
import {
  BROWSER_NOT_CONNECTED,
  isBrowserToolName,
  PRODUCT,
  type BrowserPort,
} from '@agent/agent-models';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

export type BrowserSessionOptions = {
  /** Test seam: run this CLI instead of the pinned @playwright/mcp. */
  cliPath?: string;
};

function tryResolveFrom(fromFile: string): string | null {
  try {
    const require = createRequire(fromFile);
    return join(
      dirname(require.resolve('@playwright/mcp/package.json')),
      'cli.js',
    );
  } catch {
    return null;
  }
}

/** Path to the pinned Playwright MCP CLI, or null when it is not installed. */
export function resolvePlaywrightMcpCli(): string | null {
  const fromArgv = process.argv[1];
  if (fromArgv) {
    const found = tryResolveFrom(fromArgv);
    if (found) return found;
  }
  return tryResolveFrom(join(process.cwd(), 'package.json'));
}

function childEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(commandEnv())) {
    if (value !== undefined) env[name] = value;
  }
  return env;
}

function abortError(signal: AbortSignal): Promise<never> {
  return new Promise((_, reject) => {
    if (signal.aborted) {
      reject(new Error('aborted'));
      return;
    }
    signal.addEventListener('abort', () => reject(new Error('aborted')), {
      once: true,
    });
  });
}

function textOf(result: unknown): string {
  if (!result || typeof result !== 'object') return '';
  const row = result as { content?: unknown; isError?: boolean };
  const blocks = Array.isArray(row.content) ? row.content : [];
  const text = blocks
    .map((block) => {
      if (!block || typeof block !== 'object') return '';
      const part = block as { type?: string; text?: string };
      return part.type === 'text' ? String(part.text ?? '') : '';
    })
    .filter(Boolean)
    .join('\n');
  if (text) return text;
  return row.isError ? 'Browser tool failed' : '';
}

/**
 * One run's helper: idle until the first call, then one MCP child with
 * `--extension`. Never launches a browser. close() always drops the child.
 */
export function createBrowserSession(
  options: BrowserSessionOptions = {},
): BrowserPort {
  const lifetime = new AbortController();
  let closed = false;
  let starting: Promise<Client | null> | null = null;
  let client: Client | null = null;

  async function start(signal: AbortSignal): Promise<Client | null> {
    const cli = options.cliPath ?? resolvePlaywrightMcpCli();
    if (!cli) return null;
    const combined = AbortSignal.any([lifetime.signal, signal]);
    if (combined.aborted) return null;
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [cli, '--extension'],
      stderr: 'pipe',
      env: childEnv(),
    });
    const stderr = transport.stderr as { resume?: () => void } | null;
    stderr?.resume?.();
    const next = new Client({ name: PRODUCT.command, version: '1.0.0' });
    try {
      await Promise.race([next.connect(transport), abortError(combined)]);
      return next;
    } catch {
      await next.close().catch(() => undefined);
      return null;
    }
  }

  return {
    async call(tool, args, signal) {
      if (closed) return BROWSER_NOT_CONNECTED;
      if (!isBrowserToolName(tool)) return `Browser tool not allowed: ${tool}`;
      const handle = await (starting ??= start(signal));
      if (closed || !handle) {
        starting = null;
        return BROWSER_NOT_CONNECTED;
      }
      client = handle;
      try {
        const result = await Promise.race([
          handle.callTool({ name: tool, arguments: args }),
          abortError(AbortSignal.any([lifetime.signal, signal])),
        ]);
        return textOf(result);
      } catch {
        return BROWSER_NOT_CONNECTED;
      }
    },
    async close() {
      if (closed) return;
      closed = true;
      lifetime.abort();
      const inflight = starting;
      starting = null;
      const current = client ?? (inflight ? await inflight : null);
      client = null;
      if (current) await current.close().catch(() => undefined);
    },
  };
}
