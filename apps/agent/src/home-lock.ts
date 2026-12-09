import { existsSync, linkSync, unlinkSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

let held: DatabaseSync | undefined;

/**
 * One server per agent home. Takes the home's lock for the life of this
 * process; false = another process holds it. It is an open SQLite
 * transaction, so the OS drops it when the process ends, however it ends:
 * there is no stale lock to recover.
 */
export function lockHome(home: string): boolean {
  const file = path.join(home, 'server.lock');
  createLockFile(file);
  const db = new DatabaseSync(file);
  try {
    db.exec('BEGIN EXCLUSIVE');
  } catch (error) {
    db.close();
    if (/locked|busy/i.test(error instanceof Error ? error.message : '')) return false;
    throw error;
  }
  // Kept reachable: a collected handle would close, and drop the lock.
  held = db;
  return true;
}

/**
 * The lock file exists, whole, before anyone locks it. Two starts that both
 * create an empty file and lock it at once can both win, or both lose: the
 * lock only holds on a database that already exists. So the file is built
 * under this process's own name and hard-linked into place, which fails
 * when another start got there first.
 */
function createLockFile(file: string): void {
  if (existsSync(file)) return;
  const own = `${file}.${process.pid}.tmp`;
  const init = new DatabaseSync(own);
  init.exec('CREATE TABLE IF NOT EXISTS lock (held INTEGER)');
  init.close();
  try {
    linkSync(own, file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  } finally {
    unlinkSync(own);
  }
}

/** Gives the home up early (a stop that is about to exit). */
export function unlockHome(): void {
  held?.close();
  held = undefined;
}
