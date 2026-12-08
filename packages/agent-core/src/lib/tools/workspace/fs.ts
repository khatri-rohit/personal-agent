import { spawn } from 'node:child_process';
import { open, readdir, realpath, stat } from 'node:fs/promises';
import type { Dirent } from 'node:fs';
import path from 'node:path';

import { commandEnv } from './command-env';
import {
  WORKSPACE_READ_MAX_LOAD_BYTES,
  WORKSPACE_WALK_MAX_FILES,
} from './limits';
import { isPathInside, isProtectedFile } from './path';

const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  '.next',
  'coverage',
  '.nx',
  '.turbo',
]);

export function asString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

export function truncated(text: string, max: number, label: string): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max)}\n\n(${label} truncated at ${max} chars)`;
}

export async function readTextCapped(abs: string): Promise<string> {
  const handle = await open(abs, 'r');
  try {
    const { size } = await handle.stat();
    const load = Math.min(size, WORKSPACE_READ_MAX_LOAD_BYTES);
    const buf = Buffer.alloc(load);
    await handle.read(buf, 0, load, 0);
    return buf.toString('utf8');
  } finally {
    await handle.close();
  }
}

/**
 * Walk files under root. Symlinks/junctions whose realpath leaves the root are
 * skipped (same jail as resolveWorkspacePath). `root` should already be realpath'd.
 */
export async function walkFiles(
  rootReal: string,
  signal: AbortSignal | undefined,
  acc: string[],
  start: string = rootReal,
): Promise<void> {
  const stack = [start];
  while (stack.length > 0) {
    if (signal?.aborted) throw new Error('Run cancelled');
    if (acc.length >= WORKSPACE_WALK_MAX_FILES) return;
    const dir = stack.pop();
    if (!dir) return;
    let entries: Dirent[] = [];
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (acc.length >= WORKSPACE_WALK_MAX_FILES) return;
      if (SKIP_DIRS.has(entry.name)) continue;
      if (entry.name.startsWith('.') && entry.name !== '.github') continue;

      const abs = path.join(dir, entry.name);
      let real: string;
      try {
        real = await realpath(abs);
      } catch {
        continue;
      }
      if (!isPathInside(rootReal, real)) continue;

      let info: Awaited<ReturnType<typeof stat>>;
      try {
        info = await stat(real);
      } catch {
        continue;
      }
      if (info.isDirectory()) {
        stack.push(real);
        continue;
      }
      if (info.isFile() && !isProtectedFile(real)) acc.push(real);
    }
  }
}

/** A folder name the search never enters: dependency and build output, dot folders (but `.github`). */
function skippedSegment(name: string): boolean {
  return SKIP_DIRS.has(name) || (name.startsWith('.') && name !== '.github');
}

/** Paths git would list for the folder (tracked, plus untracked not ignored), or null outside a git work tree. */
function gitListedFiles(
  rootReal: string,
  signal: AbortSignal | undefined,
): Promise<string[] | null> {
  return new Promise((resolve) => {
    const child = spawn(
      'git',
      [
        '-c',
        'core.quotepath=false',
        'ls-files',
        '--cached',
        '--others',
        '--exclude-standard',
        '-z',
      ],
      {
        cwd: rootReal,
        env: commandEnv(),
        windowsHide: true,
        ...(signal ? { signal } : {}),
      },
    );
    const chunks: Buffer[] = [];
    let size = 0;
    child.stdout.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size <= 64 * 1024 * 1024) chunks.push(chunk);
    });
    child.on('error', () => resolve(null));
    child.on('close', (code) => {
      if (code !== 0) return resolve(null);
      resolve(
        Buffer.concat(chunks).toString('utf8').split('\0').filter(Boolean),
      );
    });
  });
}

/**
 * The files glob and grep search. In a git work tree that is git's own list,
 * so what `.gitignore` ignores (a big `build/`, `target/`, `venv/`) never
 * fills the file cap and hides real code; a nested repository's folder is
 * walked. Outside git, the walk with its fixed skip list. Either way a path
 * whose real location leaves the folder is dropped (the path jail).
 */
export async function listWorkspaceFiles(
  rootReal: string,
  signal: AbortSignal | undefined,
): Promise<string[]> {
  const acc: string[] = [];
  const listed = await gitListedFiles(rootReal, signal);
  if (!listed) {
    await walkFiles(rootReal, signal, acc);
    return acc;
  }
  for (const rel of listed) {
    if (acc.length >= WORKSPACE_WALK_MAX_FILES) break;
    if (signal?.aborted) throw new Error('Run cancelled');
    const nestedRepo = rel.endsWith('/');
    const parts = rel.replace(/\/$/, '').split('/');
    if (parts.some(skippedSegment)) continue;
    const abs = path.join(rootReal, ...parts);
    let real: string;
    try {
      real = await realpath(abs);
    } catch {
      continue; // tracked but deleted on disk
    }
    if (!isPathInside(rootReal, real)) continue;
    if (nestedRepo) {
      await walkFiles(rootReal, signal, acc, real);
      continue;
    }
    try {
      if ((await stat(real)).isFile() && !isProtectedFile(real)) acc.push(real);
    } catch {
      /* gone meanwhile */
    }
  }
  return acc;
}

export async function workspaceRootReal(
  root: string | undefined,
): Promise<string | null> {
  if (!root?.trim()) return null;
  try {
    return await realpath(root);
  } catch {
    return null;
  }
}
