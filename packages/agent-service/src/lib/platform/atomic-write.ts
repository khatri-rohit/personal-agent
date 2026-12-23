/**
 * Atomic replace writes via temp file and rename.
 */

import { randomUUID } from 'node:crypto';
import { rename, rm, writeFile } from 'node:fs/promises';

/**
 * Replace `target` with `data` so a reader never sees a partial file and a
 * crash mid-write leaves the old one. The temp name is unique per write, so
 * two writes to one file in this process cannot share (and lose) a temp file;
 * the last rename wins. `mode`: the file's permissions, where the OS supports them.
 */
export async function writeFileAtomic(target: string, data: string, mode?: number): Promise<void> {
  const tmp = `${target}.${process.pid}.${randomUUID()}.tmp`;
  try {
    await writeFile(tmp, data, { encoding: 'utf8', ...(mode === undefined ? {} : { mode }) });
    await rename(tmp, target);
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
