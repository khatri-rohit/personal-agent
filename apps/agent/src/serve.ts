import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';

import type { ServerInfo } from '@agent/agent-models';
import { createApp, isLoopbackHost, resolveUiDir } from '@agent/agent-http';
import {
  createAgentService,
  loadConfig,
  resolveHome,
} from '@agent/agent-service';

import { lockHome, unlockHome } from './home-lock';
import { pickFolderDialog } from './pick-folder';
import type { Install } from './runtime';
import { liveServer, removeServerFile, writeServerFile, type LiveServer } from './server-file';
import { say } from './say';
import { serverClient } from './server-client';
import { consoleToLog, openLog } from './terminal';

export type ServeOptions = {
  install: Install;
  /** The agent home, over AGENT_HOME (already resolved against the caller's cwd). */
  home?: string;
  host: string;
  /** 0 = any free port. Absent = the last one used, else 3333, else any. */
  port?: number;
  /** Serve the chat UI that ships with this build; false = headless. */
  ui: boolean;
  /** Another address that shows the chat UI (the development server's). */
  uiUrl?: string;
};

/** `started`: this process serves the home. Otherwise another process already did, and keeps doing so. */
export type ServeResult =
  | { started: true; server: ServerInfo }
  /** `runsOtherCode`: the running server's code differs from this build's (it needs a restart to run the new code). */
  | { started: false; server: LiveServer; runsOtherCode: boolean };

/** How long a stop waits for runs to write their last rows (post-run compaction can be a model call). */
const DRAIN_MS = 10_000;
/** How long a second start waits for the first, which holds the home's lock, to answer. */
const ATTACH_WAIT_MS = 10_000;

/**
 * One service, one HTTP server, one port: the API and (unless headless) the
 * chat UI. One server per home: when the home already has one, this returns
 * it instead of starting a second.
 */
export async function serve(options: ServeOptions): Promise<ServeResult> {
  const { host, install } = options;
  // The host's settings, read from the environment once; --home wins over AGENT_HOME.
  const env = options.home ? { ...process.env, AGENT_HOME: options.home } : process.env;
  const config = loadConfig(env, os.homedir());
  const home = resolveHome(config);
  mkdirSync(home, { recursive: true });

  // Before any file of the home is opened. A server from before the lock existed is found by its file.
  const running = await liveServer(home);
  const replaced = running !== null && (await madeWay(running, install));
  if (running && !replaced) return attached(running, install);
  if (!(await takeLock(home, replaced ? DRAIN_MS : 0))) return attached(await otherServer(home), install);

  // Every path is resolved. Run from the home: Windows locks a running
  // program's folder, which must not be the user's project.
  process.chdir(home);
  const { logger, file: logFile } = openLog(home);
  consoleToLog(logger);

  const service = createAgentService({
    config,
    install: {
      skillsDir: install.skillsDir,
      harnessVersion: install.build?.harness ?? null,
      productVersion: install.build?.version ?? null,
    },
  });
  const uiDir = options.ui ? resolveUiDir(install.uiDir) : null;
  const app = createApp(service, logger, {
    uiDir,
    browser: isLoopbackHost(host),
    pickFolder: pickFolderDialog,
    stop: () => {
      say('\n  A newer version was started: this one stops.\n');
      void stop(0);
    },
  });
  const server = await listen(app, host, options.port, home);
  const port = (server.address() as AddressInfo).port;
  // The chat page answers approvals, so the agent's browser must never use it.
  service.browsers.setOwnAddress({
    port,
    origins: options.uiUrl ? [new URL(options.uiUrl).origin] : [],
    hosts: (env.AGENT_ALLOWED_HOSTS ?? '')
      .split(',')
      .map((name) => name.trim().toLowerCase())
      .filter(Boolean),
  });
  const info: ServerInfo = { pid: process.pid, host, port, agentHome: home, startedAt: new Date().toISOString() };
  writeServerFile(home, info);

  let stopping = false;
  /** Saves and closes everything, then exits. Once: a second call exits at once. */
  const stop = async (code: number): Promise<void> => {
    if (stopping) process.exit(1);
    stopping = true;
    try {
      logger.info('stopping: refusing new runs, cancelling the ones going');
      if (!(await service.close(DRAIN_MS))) logger.warn(`some runs did not settle within ${DRAIN_MS / 1000}s`);
      removeServerFile(home);
      server.closeAllConnections();
      server.close();
      // Closing SQLite folds catalog.db-wal into the database: a copy of the stopped home is complete.
      (await service.threads()).close();
      unlockHome();
    } finally {
      process.exit(code);
    }
  };
  // Ctrl+C, SIGTERM, or (Windows) closing the console or Ctrl+Break.
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK'] as const) process.on(signal, () => void stop(0));
  for (const event of ['uncaughtException', 'unhandledRejection'] as const) {
    process.on(event, (error: unknown) => {
      logger.fatal({ err: error }, event);
      say(`\n  Stopped by an unexpected error: ${error instanceof Error ? error.message : String(error)}\n  Details: ${logFile}\n`);
      void stop(1);
    });
  }

  logger.info({ host, port, home, build: install.build ?? 'no stamp', ui: uiDir ?? 'none (headless)' }, 'api ready');
  // Looks for the optional local services, in the background.
  service.features.now();
  return { started: true, server: info };
}

/**
 * Listens on `port`, or on the first free one of: the last port used, 3333,
 * any. The port is remembered because the browser keeps its
 * preferences per port, and so that a bookmark keeps working.
 */
async function listen(app: ReturnType<typeof createApp>, host: string, port: number | undefined, home: string): Promise<Server> {
  const file = path.join(home, 'last-port');
  let last = NaN;
  try {
    last = Number(readFileSync(file, 'utf8'));
  } catch {
    // First start.
  }
  const ports = port === undefined ? [...(last > 0 && last < 65536 ? [last] : []), 3333, 0] : [port];
  for (const [i, candidate] of ports.entries()) {
    try {
      const server = await new Promise<Server>((resolve, reject) => {
        const listening = app.listen(candidate, host, () => resolve(listening));
        listening.on('error', reject);
      });
      if (port === undefined) writeFileSync(file, `${(server.address() as AddressInfo).port}\n`);
      return server;
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      // EACCES: Windows reserves port ranges.
      if (code !== 'EADDRINUSE' && code !== 'EACCES') throw error;
      if (i === ports.length - 1) throw new Error(`Port ${candidate} is in use by another program. Choose another with --port.`);
    }
  }
  throw new Error('No free port.');
}

/** After an upgrade: the old version's server stops for this one, unless a run is going. */
async function madeWay(running: LiveServer, install: Install): Promise<boolean> {
  if (!install.build || !running.productVersion || running.productVersion === install.build.version) return false;
  try {
    return (await serverClient(running).request('server.stop')).ok;
  } catch {
    return false;
  }
}

async function takeLock(home: string, waitMs: number): Promise<boolean> {
  for (const deadline = Date.now() + waitMs; ; ) {
    if (lockHome(home)) return true;
    if (Date.now() >= deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

/** Another process holds the home's lock: it is starting, or stopping. */
async function otherServer(home: string): Promise<LiveServer> {
  for (const deadline = Date.now() + ATTACH_WAIT_MS; Date.now() < deadline; ) {
    const server = await liveServer(home);
    if (server) return server;
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  throw new Error(`Another process is using ${home} but does not answer. Wait for it to stop, or end it, then try again.`);
}

function attached(server: LiveServer, install: Install): ServeResult {
  const here = install.build?.harness ?? null;
  const there = server.harnessVersion;
  const runsOtherCode = Boolean(here && there && (here.sha !== there.sha || here.dirty !== there.dirty));
  return { started: false, server, runsOtherCode };
}
