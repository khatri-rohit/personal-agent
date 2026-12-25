/**
 * Atomic replace writes via temp file and rename.
 */

import { randomUUID } from 'node:crypto';
import { chmod, rename, rm, stat, writeFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';

const HELD_CODES = new Set(['EPERM', 'EACCES', 'EBUSY']);
const HELD_WAIT_MS = 2_000;
const HELD_RETRY_MAX_MS = 50;

/**
 * Windows refuses to replace a file while anyone has it open, a reader in
 * this process or a virus scanner. They let go in moments, so wait a little;
 * one that is still held after `HELD_WAIT_MS` is an error.
 */
async function replaceFile(from: string, to: string): Promise<void> {
  const giveUpAt = Date.now() + HELD_WAIT_MS;
  for (let wait = 1; ; wait = Math.min(wait * 2, HELD_RETRY_MAX_MS)) {
    try {
      return await rename(from, to);
    } catch (error) {
      const held =
        process.platform === 'win32' &&
        HELD_CODES.has((error as NodeJS.ErrnoException).code ?? '');
      if (!held || Date.now() >= giveUpAt) throw error;
    }
    await sleep(wait);
  }
}

/** The permissions `target` has now: the new file replaces it, so it has to get them. Windows keeps none. */
async function modeOf(target: string): Promise<number | undefined> {
  if (process.platform === 'win32') return undefined;
  try {
    return (await stat(target)).mode & 0o777;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

/**
 * Replace `target` with `data` so a reader never sees a partial file and a
 * crash mid-write leaves the old one. The temp name is unique per write, so
 * two writes to one file in this process cannot share (and lose) a temp file;
 * the last rename wins. `mode`: the file's permissions, where the OS supports them;
 * without it the file keeps the ones it has.
 */
export async function writeFileAtomic(target: string, data: string, mode?: number): Promise<void> {
  const tmp = `${target}.${process.pid}.${randomUUID()}.tmp`;
  try {
    const kept = mode ?? (await modeOf(target));
    await writeFile(tmp, data, { encoding: 'utf8', ...(kept === undefined ? {} : { mode: kept }) });
    // `writeFile` takes the umask off the mode.
    if (kept !== undefined) await chmod(tmp, kept);
    await replaceFile(tmp, target);
  } catch (error) {
    await rm(tmp, { force: true }).catch(() => undefined);
    throw error;
  }
}

/** Pretty JSON with a trailing newline: the shape every file under the agent home is written in. */
export function jsonFileText(value: unknown): string {
  return `${JSON.stringify(value, null, 2)}\n`;
}

/** Atomic pretty-JSON write; `mode` sets the file's permissions where the OS supports them. */
export async function writeJsonAtomic(target: string, value: unknown, mode?: number): Promise<void> {
  await writeFileAtomic(target, jsonFileText(value), mode);
}
