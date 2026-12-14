import { mkdir, readdir, rm, rmdir } from 'node:fs/promises';
import path from 'node:path';

import { BROWSER_LIMITS, type BrowserPort } from '@agent/agent-models';

import { createBrowserSession, type BrowserSession } from './browser-session';
import { tabGroupName, type BrowserSetup } from './browser-setup';

/** How long a server stop waits for the helpers to end. */
const CLOSE_MS = 2_000;

/**
 * Files the helper writes by itself: page snapshots, console logs, and the
 * screenshots it saves under a time stamp (`page-<time>.<ext>`). Everything
 * else in the folder is a download of the user's, whatever its name.
 */
const HELPER_FILES =
  /^(?:page|console)-.*\.(?:yml|log)$|^(?:page|console)-\d{4}-\d{2}-\d{2}T[\d.:,-]+Z\.(?:png|jpeg|jpg|webp)$/;

type Open = {
  session: BrowserSession;
  /** The token it connects with: a new or removed one ends the connection. */
  token: string | null;
  runs: number;
  idle?: NodeJS.Timeout;
};

/** Where the harness's own chat page answers. */
export type OwnAddress = {
  port: number;
  /** Other origins that show the same page (the development UI). */
  origins: readonly string[];
  /** Host names the server also answers to, in lower case. */
  hosts: readonly string[];
};

/**
 * The threads' browser connections, one each. A run borrows its thread's and
 * gives it back, so the next run continues on the same tabs. One that no run
 * uses ends after a while; its tabs stay open for the user.
 */
export class BrowserSessions {
  private readonly open = new Map<string, Open>();
  /** Sites the user allowed, per thread, until the server stops. */
  private readonly sites = new Map<string, Set<string>>();
  private own: OwnAddress | null = null;

  constructor(private readonly setup: BrowserSetup) {}

  /** Set once the server listens. The chat page answers approvals, so the agent must never use it. */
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
    // Any host on our port: this computer has more names than can be listed.
    return (
      port === this.own.port ||
      this.own.origins.includes(url.origin) ||
      this.own.hosts.includes(url.hostname.toLowerCase())
    );
  }

  /** The thread's browser, for one run. Nothing starts before the first call. */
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
        // A server that died left its files.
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
    // A new connection of the thread can have its own files there already.
    if (!this.open.has(threadId)) {
      await removeHelperFiles(this.outputDir(threadId));
    }
  }

  /** The thread is deleted: end its connection and forget its sites. Files the user downloaded stay. */
  async forget(threadId: string): Promise<void> {
    await this.close(threadId);
    this.sites.delete(threadId);
  }

  /** The server stops. Bounded: a helper that hangs must not hold it. */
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
  // Fails, as it should, when downloads are left.
  await rmdir(dir).catch(() => undefined);
}
