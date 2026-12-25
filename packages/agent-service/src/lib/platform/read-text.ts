/**
 * Reading a file that may not exist yet.
 */

import { readFile } from 'node:fs/promises';

/**
 * The file's text, or null when there is no such file. Any other failure is
 * thrown: a caller that took a held or unreadable file for an empty one would
 * write that emptiness back over it.
 */
export async function readTextIfExists(file: string): Promise<string | null> {
  try {
    return await readFile(file, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}
