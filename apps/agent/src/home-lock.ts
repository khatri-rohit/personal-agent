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
  const db = new DatabaseSync(path.join(home, 'server.lock'));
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

/** Gives the home up early (a stop that is about to exit). */
export function unlockHome(): void {
  held?.close();
  held = undefined;
}
