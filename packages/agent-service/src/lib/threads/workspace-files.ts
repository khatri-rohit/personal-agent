/**
 * Bounded file/folder catalog for the composer @ picker, and admission of
 * file mentions on a start-run. Paths are workspace-relative POSIX.
 */

import { spawn } from 'node:child_process';
import { readdir, realpath, stat } from 'node:fs/promises';
import type { Dirent } from 'node:fs';
import path from 'node:path';

import {
  fileMentions,
  isWorkspaceKind,
  type MessageAttachment,
  type ThreadKind,
  type WorkspaceFileEntry,
} from '@agent/agent-models';
import { commandEnv, resolveWorkspacePath } from '@agent/agent-core';

export const WORKSPACE_FILE_PICKER_CAP = 2000;

const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  '.next',
  'coverage',
  '.nx',
  '.turbo',
]);

const LOCKFILES = new Set([
  'package-lock.json',
  'yarn.lock',
  'pnpm-lock.yaml',
  'bun.lock',
  'bun.lockb',
  'Cargo.lock',
  'poetry.lock',
  'composer.lock',
  'Gemfile.lock',
]);

const BINARY_EXT = new Set([
  'png',
  'jpg',
  'jpeg',
  'gif',
  'webp',
  'ico',
  'bmp',
  'pdf',
  'zip',
  'gz',
  'tgz',
  'tar',
  '7z',
  'woff',
  'woff2',
  'ttf',
  'eot',
  'mp3',
  'mp4',
  'webm',
  'wasm',
  'exe',
  'dll',
  'so',
  'dylib',
  'bin',
  'class',
  'o',
  'obj',
  'pyc',
  'pyo',
]);

function posixRel(root: string, abs: string): string {
  return path.relative(root, abs).split(path.sep).join('/');
}

function isInside(root: string, candidate: string): boolean {
  const rel = path.relative(root, candidate);
  if (rel === '') return true;
  if (path.isAbsolute(rel)) return false;
  return rel !== '..' && !rel.startsWith(`..${path.sep}`);
}

function skippedName(name: string): boolean {
  return SKIP_DIRS.has(name) || (name.startsWith('.') && name !== '.github');
}

function skippedFile(name: string): boolean {
  if (LOCKFILES.has(name)) return true;
  const dot = name.lastIndexOf('.');
  if (dot <= 0) return false;
  return BINARY_EXT.has(name.slice(dot + 1).toLowerCase());
}

function entryName(rel: string): string {
  const slash = rel.lastIndexOf('/');
  return slash < 0 ? rel : rel.slice(slash + 1);
}

function parentDirs(rel: string): string[] {
  const parts = rel.split('/');
  const out: string[] = [];
  for (let i = 0; i < parts.length - 1; i++) {
    out.push(parts.slice(0, i + 1).join('/'));
  }
  return out;
}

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

async function walkEntries(
  rootReal: string,
  signal: AbortSignal | undefined,
): Promise<{ files: string[]; folders: string[] }> {
  const files: string[] = [];
  const folders: string[] = [];
  const stack = [rootReal];
  while (stack.length > 0) {
    if (signal?.aborted) throw new Error('Run cancelled');
    if (files.length >= WORKSPACE_FILE_PICKER_CAP) break;
    const dir = stack.pop();
    if (!dir) break;
    let entries: Dirent[] = [];
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (files.length >= WORKSPACE_FILE_PICKER_CAP) break;
      if (skippedName(entry.name)) continue;
      const abs = path.join(dir, entry.name);
      let real: string;
      try {
        real = await realpath(abs);
      } catch {
        continue;
      }
      if (!isInside(rootReal, real)) continue;
      let info: Awaited<ReturnType<typeof stat>>;
      try {
        info = await stat(real);
      } catch {
        continue;
      }
      const rel = posixRel(rootReal, real);
      if (!rel || rel === '.') continue;
      if (info.isDirectory()) {
        folders.push(rel);
        stack.push(real);
        continue;
      }
      if (info.isFile() && !skippedFile(entry.name)) files.push(rel);
    }
  }
  return { files, folders };
}

function toCatalog(files: string[], folders: string[]): WorkspaceFileEntry[] {
  const seen = new Set<string>();
  const out: WorkspaceFileEntry[] = [];
  for (const rel of folders) {
    if (seen.has(rel)) continue;
    seen.add(rel);
    out.push({ path: rel, name: entryName(rel), kind: 'folder' });
  }
  for (const rel of files) {
    if (seen.has(rel) || skippedFile(entryName(rel))) continue;
    if (rel.split('/').some(skippedName)) continue;
    seen.add(rel);
    out.push({ path: rel, name: entryName(rel), kind: 'file' });
  }
  out.sort((a, b) => a.path.localeCompare(b.path));
  return out;
}

export async function listWorkspacePickerFiles(
  root: string,
  signal?: AbortSignal,
): Promise<WorkspaceFileEntry[]> {
  let rootReal: string;
  try {
    rootReal = await realpath(root);
  } catch {
    return [];
  }
  const listed = await gitListedFiles(rootReal, signal);
  if (!listed) {
    const walked = await walkEntries(rootReal, signal);
    return toCatalog(walked.files, walked.folders);
  }
  const files: string[] = [];
  const folders = new Set<string>();
  for (const rel of listed) {
    if (files.length >= WORKSPACE_FILE_PICKER_CAP) break;
    if (signal?.aborted) throw new Error('Run cancelled');
    const parts = rel.replace(/\/$/, '').split('/');
    if (parts.some(skippedName)) continue;
    const name = parts[parts.length - 1] ?? rel;
    if (skippedFile(name)) continue;
    const abs = path.join(rootReal, ...parts);
    let real: string;
    try {
      real = await realpath(abs);
    } catch {
      continue;
    }
    if (!isInside(rootReal, real)) continue;
    try {
      if (!(await stat(real)).isFile()) continue;
    } catch {
      continue;
    }
    const posix = posixRel(rootReal, real);
    if (!posix || posix === '.') continue;
    files.push(posix);
    for (const dir of parentDirs(posix)) folders.add(dir);
  }
  return toCatalog(files, [...folders]);
}

export async function fileMentionAdmissionError(
  thread: { kind?: ThreadKind; workspaceRoot?: string | null },
  attachments: MessageAttachment[] | undefined,
): Promise<string | undefined> {
  const mentioned = fileMentions(attachments);
  if (mentioned.length === 0) return undefined;
  if (!isWorkspaceKind(thread.kind) || !thread.workspaceRoot) {
    return 'file mentions are only allowed on a workspace thread';
  }
  for (const mention of mentioned) {
    const resolved = await resolveWorkspacePath(
      thread.workspaceRoot,
      mention.path,
    );
    if (!resolved.ok) return resolved.error;
  }
  return undefined;
}
