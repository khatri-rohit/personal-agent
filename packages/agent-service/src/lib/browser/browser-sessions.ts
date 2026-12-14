/**
 * Pool of per-thread browser sessions and site allowlists for the HTTP host.
 */

import { mkdir, readdir, rm, rmdir } from 'node:fs/promises';
import path from 'node:path';

import { BROWSER_LIMITS, type BrowserPort } from '@agent/agent-models';

import { createBrowserSession, type BrowserSession } from './browser-session';
import { tabGroupName, type BrowserSetup } from './browser-setup';

const CLOSE_MS = 2_000;

const HELPER_FILES =
  /^(?:page|console)-.*\.(?:yml|log)$|^(?:page|console)-\d{4}-\d{2}-\d{2}T[\d.:,-]+Z\.(?:png|jpeg|jpg|webp)$/;

type Open = {
  session: BrowserSession;
  token: string | null;
  runs: number;
  idle?: NodeJS.Timeout;
};

export type OwnAddress = {
  port: number;
  origins: readonly string[];
  hosts: readonly string[];
};

/**
 * The threads' browser connections, one each. A run borrows its thread's and
 * gives it back, so the next run continues on the same tabs. One that no run
 * uses ends after a while; its tabs stay open for the user.
 */
export class BrowserSessions {
  private readonly open = new Map<string, Open>();
  private readonly sites = new Map<string, Set<string>>();
  private own: OwnAddress | null = null;

  constructor(private readonly setup: BrowserSetup) {}

  setOwnAddress(address: OwnAddress): void {
    this.own = address;
  }

  private isOwnPage(raw: string): boolean {
    if (!this.own) return false;
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      return false;
    }
    const port = Number(url.port) || (url.protocol === 'https:' ? 443 : 80);
    return (
      port === this.own.port ||
      this.own.origins.includes(url.origin) ||
      this.own.hosts.includes(url.hostname.toLowerCase())
    );
  }

  borrow(threadId: string): { port: BrowserPort; release(): void } {
    const token = this.setup.token();
    let entry = this.open.get(threadId);
    if (entry && entry.token !== token) {
      void this.close(threadId);
      entry = undefined;
    }
    if (!entry) {
      entry = { session: this.create(threadId), token, runs: 0 };
      this.open.set(threadId, entry);
    }
    const borrowed = entry;
    clearTimeout(borrowed.idle);
    borrowed.runs += 1;
    borrowed.session.beginRun();
    let released = false;
    return {
      port: borrowed.session.port,
      release: () => {
        if (released) return;
        released = true;
        borrowed.runs -= 1;
        if (borrowed.runs > 0 || this.open.get(threadId) !== borrowed) return;
        borrowed.idle = setTimeout(
          () => void this.close(threadId),
          BROWSER_LIMITS.idleMs,
        );
        borrowed.idle.unref();
      },
    };
  }

  private create(threadId: string): BrowserSession {
    let sites = this.sites.get(threadId);
    if (!sites) {
      sites = new Set();
      this.sites.set(threadId, sites);
    }
    const outputDir = this.outputDir(threadId);
    return createBrowserSession({
      sites,
      isOwnPage: (url) => this.isOwnPage(url),
      launch: async () => {
        await removeHelperFiles(outputDir);
        await mkdir(outputDir, { recursive: true });
        return this.setup.launch({
          sessionName: tabGroupName(threadId),
          outputDir,
        });
      },
    });
  }

  private outputDir(threadId: string): string {
    return path.join(this.setup.dir, 'output', threadId);
  }

  private async close(threadId: string): Promise<void> {
    const entry = this.open.get(threadId);
    if (!entry) return;
    this.open.delete(threadId);
    clearTimeout(entry.idle);
    await entry.session.close();
    if (!this.open.has(threadId)) {
      await removeHelperFiles(this.outputDir(threadId));
    }
  }

  async forget(threadId: string): Promise<void> {
    await this.close(threadId);
    this.sites.delete(threadId);
  }

  async closeAll(): Promise<void> {
    const closing = [...this.open.keys()].map((threadId) =>
      this.close(threadId).catch(() => undefined),
    );
    if (closing.length === 0) return;
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([
      Promise.all(closing),
      new Promise((resolve) => {
        timer = setTimeout(resolve, CLOSE_MS);
      }),
    ]);
    clearTimeout(timer);
  }
}

/** Delete what the helper wrote by itself, and the folder when nothing else is in it. */
export async function removeHelperFiles(dir: string): Promise<void> {
  const names = await readdir(dir).catch(() => [] as string[]);
  for (const name of names) {
    if (!HELPER_FILES.test(name)) continue;
    await rm(path.join(dir, name), { force: true }).catch(() => undefined);
  }
  await rmdir(dir).catch(() => undefined);
}
