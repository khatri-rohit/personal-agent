/**
 * The thread catalog: the SQLite tables (threads, the full-text index,
 * search meta) and every query over them — list and page, spaces, insert,
 * update, row deletes, and search. No per-thread files live here.
 */

import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import {
  normalizeThreadKind,
  parseProviderId,
  sameWorkspaceRoot,
  workspaceRootKey,
  type ContextWindowMode,
  type LedgerEnvelope,
  type ProviderId,
  type Thread,
  type ThreadKind,
  type ThreadSpace,
} from '@agent/agent-models';
import { looksLikeSecret, type SessionSearchHit } from '@agent/agent-core';

const THREAD_PAGE_MAX = 100;
/** The catalog columns every thread read selects, in rowToThread's order. */
const THREAD_COLUMNS =
  'id, title, model, pinned, created_at, updated_at, kind, workspace_root, parent_thread_id, parent_run_id, context_window_mode, provider';
/** Rows created before the kinds were normalized keep their old name. */
const SQL_WORKSPACE_KIND = `(kind = 'workspace' OR kind = 'coding')`;
const SQL_HOME_KIND = `(kind IS NULL OR kind = 'home' OR kind = 'research')`;
/** The workspace-root key in SQL: the TS `workspaceRootKey`, registered on the connection. */
const SQL_ROOT_KEY = 'workspace_root_key(workspace_root)';

export class InvalidThreadCursorError extends Error {
  constructor() {
    super('cursor is invalid');
    this.name = 'InvalidThreadCursorError';
  }
}

export type ThreadListFilter = {
  kind?: ThreadKind;
  workspaceRoot?: string;
  includeSubagents?: boolean;
  q?: string;
  limit?: number;
  cursor?: string;
};

export type ThreadPage = {
  threads: Thread[];
  nextCursor: string | null;
  hasMore: boolean;
};

type NewThreadRow = {
  id: string;
  title: string;
  model: string;
  provider?: ProviderId;
  createdAt: string;
  kind: ThreadKind;
  workspaceRoot: string | null;
  parentThreadId?: string;
  parentRunId?: string;
  subagentProfile?: string;
};

type ThreadChanges = {
  title?: string;
  model?: string;
  provider?: ProviderId;
  pinned?: boolean;
  kind?: ThreadKind;
  workspaceRoot?: string | null;
  contextWindowMode?: ContextWindowMode;
};

/**
 * The root key the catalog has always compared and grouped by in SQL: trailing
 * slashes, then trailing backslashes, removed; inner backslashes become
 * slashes; lower-cased. Not `workspaceRootKey` (which also trims): stored rows
 * must group and match exactly as before.
 */
function sqlRootKey(value: unknown): string {
  const root = typeof value === 'string' ? value : '';
  return root
    .replace(/\/+$/, '')
    .replace(/\\+$/, '')
    .replace(/\\/g, '/')
    .toLowerCase();
}

export class ThreadCatalog {
  constructor(readonly db: DatabaseSync) {
    db.function('workspace_root_key', { deterministic: true }, sqlRootKey);
  }

  close(): void {
    this.db.close();
  }

  listThreads(filter?: {
    kind?: ThreadKind;
    workspaceRoot?: string;
    includeSubagents?: boolean;
  }): Thread[] {
    const rows = this.db
      .prepare(
        `SELECT ${THREAD_COLUMNS}
         FROM threads
         ORDER BY pinned DESC, updated_at DESC`,
      )
      .all() as CatalogThreadRow[];
    const threads = rows.map(rowToThread);
    return threads.filter((thread) => {
      if (filter?.kind && (thread.kind ?? 'home') !== filter.kind) {
        return false;
      }
      if (
        filter?.workspaceRoot &&
        !sameWorkspaceRoot(thread.workspaceRoot, filter.workspaceRoot)
      ) {
        return false;
      }
      if (
        !filter?.includeSubagents &&
        thread.parentThreadId !== undefined
      ) {
        return false;
      }
      return true;
    });
  }

  listThreadPage(filter: ThreadListFilter = {}): ThreadPage {
    const limit = clampPageLimit(filter.limit);
    const cursor = filter.cursor ? decodeThreadCursor(filter.cursor) : undefined;
    if (filter.cursor && !cursor) {
      throw new InvalidThreadCursorError();
    }

    const { sql, params } = catalogWhere(filter, cursor);
    const rows = this.db
      .prepare(
        `SELECT ${THREAD_COLUMNS}
         FROM threads
         WHERE ${sql}
         ORDER BY pinned DESC, updated_at DESC, id DESC
         LIMIT ?`,
      )
      .all(...params, limit + 1) as CatalogThreadRow[];

    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;
    const threads = page.map(rowToThread);
    const last = threads[threads.length - 1];
    return {
      threads,
      hasMore,
      nextCursor: hasMore && last ? encodeThreadCursor(last) : null,
    };
  }

  listThreadSpaces(): ThreadSpace[] {
    const rows = this.db
      .prepare(
        `SELECT workspace_root AS workspaceRoot,
                MAX(updated_at) AS updatedAt,
                COUNT(*) AS threadCount
         FROM threads
         WHERE parent_thread_id IS NULL
           AND workspace_root IS NOT NULL
           AND workspace_root != ''
           AND ${SQL_WORKSPACE_KIND}
         GROUP BY ${SQL_ROOT_KEY}
         ORDER BY MAX(updated_at) DESC`,
      )
      .all() as {
        workspaceRoot: string;
        updatedAt: string;
        threadCount: number;
      }[];
    return rows.map((row) => ({
      workspaceRoot: row.workspaceRoot,
      updatedAt: row.updatedAt,
      threadCount: Number(row.threadCount),
    }));
  }

  getThread(id: string): Thread | undefined {
    const row = this.db
      .prepare(
        `SELECT ${THREAD_COLUMNS}
         FROM threads WHERE id = ?`,
      )
      .get(id) as CatalogThreadRow | undefined;
    return row ? rowToThread(row) : undefined;
  }

  insertThread(row: NewThreadRow): void {
    this.db
      .prepare(
        `INSERT INTO threads (id, title, model, pinned, created_at, updated_at, last_seq, kind, workspace_root, parent_thread_id, parent_run_id, subagent_profile, provider)
         VALUES (?, ?, ?, 0, ?, ?, 0, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        row.id,
        row.title,
        row.model,
        row.createdAt,
        row.createdAt,
        row.kind,
        row.workspaceRoot,
        row.parentThreadId ?? null,
        row.parentRunId ?? null,
        row.subagentProfile ?? null,
        row.provider ?? null,
      );
  }

  updateThread(id: string, changes: ThreadChanges): Thread | undefined {
    const current = this.getThread(id);
    if (!current) return undefined;
    if (changes.contextWindowMode !== undefined) {
      this.db
        .prepare(`UPDATE threads SET context_window_mode = ? WHERE id = ?`)
        .run(changes.contextWindowMode, id);
    }

    const title = changes.title ?? current.title;
    const model = changes.model ?? current.model;
    const provider = changes.provider ?? current.provider ?? null;
    const pinned =
      changes.pinned !== undefined ? (changes.pinned ? 1 : 0) : current.pinned ? 1 : 0;
    const kind: ThreadKind = normalizeThreadKind(
      changes.kind ?? current.kind ?? 'home',
    );
    const workspaceRoot =
      changes.workspaceRoot === undefined
        ? (current.workspaceRoot ?? null)
        : changes.workspaceRoot;

    this.db
      .prepare(
        `UPDATE threads SET title = ?, model = ?, provider = ?, pinned = ?, kind = ?, workspace_root = ? WHERE id = ?`,
      )
      .run(title, model, provider, pinned, kind, workspaceRoot, id);

    return this.getThread(id);
  }

  subagentProfile(id: string): string | undefined {
    const row = this.db
      .prepare(`SELECT subagent_profile FROM threads WHERE id = ?`)
      .get(id) as { subagent_profile?: string | null } | undefined;
    return row?.subagent_profile ?? undefined;
  }

  /** The child rows of a thread, in the shape `deleteChildThreads` selects on. */
  childThreads(parentThreadId: string): Array<{
    id: string;
    parentRunId?: string;
    createdAt: string;
  }> {
    const rows = this.db
      .prepare(`SELECT id, parent_run_id, created_at FROM threads WHERE parent_thread_id = ?`)
      .all(parentThreadId) as {
      id: string;
      parent_run_id?: string | null;
      created_at: string;
    }[];
    return rows.map((row) => ({
      id: row.id,
      ...(row.parent_run_id ? { parentRunId: row.parent_run_id } : {}),
      createdAt: row.created_at,
    }));
  }

  deleteThreadRows(id: string): void {
    this.db.prepare(`DELETE FROM threads WHERE id = ?`).run(id);
    this.db.prepare(`DELETE FROM messages_fts WHERE thread_id = ?`).run(id);
  }

  /** Persist the ledger tail; `updatedAt` also bumps the thread's timestamp (new envelope or rewind). */
  setLastSeq(threadId: string, seq: number, updatedAt?: string): void {
    if (updatedAt === undefined) {
      this.db
        .prepare(`UPDATE threads SET last_seq = ? WHERE id = ?`)
        .run(seq, threadId);
      return;
    }
    this.db
      .prepare(`UPDATE threads SET last_seq = ?, updated_at = ? WHERE id = ?`)
      .run(seq, updatedAt, threadId);
  }

  searchMessages(
    query: string,
    options: { excludeThreadId?: string; limit: number },
  ): SessionSearchHit[] {
    const words = query
      .split(/\s+/)
      .map((word) => word.trim())
      .filter((word) => word.length > 0)
      .slice(0, 12);
    if (words.length === 0) return [];
    const match = words.map((word) => `"${word.replace(/"/g, '""')}"`).join(' OR ');
    const rows = this.db
      .prepare(
        `SELECT messages_fts.thread_id AS threadId, t.title AS title,
                messages_fts.seq AS seq, messages_fts.role AS role,
                snippet(messages_fts, 0, '[', ']', '…', 16) AS snippet
           FROM messages_fts JOIN threads t ON t.id = messages_fts.thread_id
          WHERE messages_fts MATCH ? AND messages_fts.thread_id != ?
            AND t.parent_thread_id IS NULL
          ORDER BY rank LIMIT ?`,
      )
      .all(match, options.excludeThreadId ?? '', options.limit) as Array<{
      threadId: string;
      title: string;
      seq: number;
      role: string;
      snippet: string;
    }>;
    return rows.map((row) => ({
      threadId: row.threadId,
      title: row.title,
      seq: Number(row.seq),
      role: row.role === 'assistant' ? 'assistant' : 'user',
      snippet: row.snippet,
    }));
  }

  dropSearchAfter(threadId: string, keepThroughSeq: number): void {
    this.db
      .prepare(`DELETE FROM messages_fts WHERE thread_id = ? AND seq > ?`)
      .run(threadId, keepThroughSeq);
  }

  /** Index every ledger row once, when the index is first created for this home. */
  async backfillSearchIndex(
    readEnvelopes: (threadId: string) => Promise<LedgerEnvelope[]>,
  ): Promise<void> {
    const done = this.db
      .prepare(`SELECT value FROM search_meta WHERE key = 'backfilled'`)
      .get() as { value?: string } | undefined;
    if (done?.value) return;
    const ids = this.db.prepare(`SELECT id FROM threads`).all() as Array<{ id: string }>;
    let unread = 0;
    for (const { id } of ids) {
      let envelopes: LedgerEnvelope[];
      try {
        envelopes = await readEnvelopes(id);
      } catch (error) {
        unread += 1;
        console.warn(
          `[search] ${id} was not indexed:`,
          error instanceof Error ? error.message : error,
        );
        continue;
      }
      this.db.prepare(`DELETE FROM messages_fts WHERE thread_id = ?`).run(id);
      for (const envelope of envelopes) this.indexForSearch(envelope);
    }
    // Not done while a ledger could not be read: the next start tries again.
    if (unread > 0) return;
    this.db
      .prepare(`INSERT OR REPLACE INTO search_meta (key, value) VALUES ('backfilled', ?)`)
      .run(new Date().toISOString());
  }

  indexForSearch(envelope: LedgerEnvelope): void {
    const { record } = envelope;
    if (record.role !== 'user' && record.role !== 'assistant') return;
    const text = typeof record.content === 'string' ? record.content.trim() : '';
    if (!text || looksLikeSecret(text)) return;
    this.db
      .prepare(`INSERT INTO messages_fts (body, thread_id, seq, role) VALUES (?, ?, ?, ?)`)
      .run(text, envelope.threadId, envelope.seq, record.role);
  }
}

function clampPageLimit(limit: number | undefined): number {
  if (limit === undefined || !Number.isFinite(limit)) return THREAD_PAGE_MAX;
  const n = Math.floor(limit);
  if (n < 1) return 1;
  return Math.min(n, THREAD_PAGE_MAX);
}

function encodeThreadCursor(thread: Thread): string {
  const pinned = thread.pinned ? '1' : '0';
  return Buffer.from(`${pinned}|${thread.updatedAt}|${thread.id}`, 'utf8').toString(
    'base64url',
  );
}

function decodeThreadCursor(
  raw: string,
): { pinned: number; updatedAt: string; id: string } | undefined {
  let decoded: string;
  try {
    decoded = Buffer.from(raw, 'base64url').toString('utf8');
  } catch {
    return undefined;
  }
  const sep1 = decoded.indexOf('|');
  const sep2 = decoded.indexOf('|', sep1 + 1);
  if (sep1 < 0 || sep2 < 0) return undefined;
  const pinnedBit = decoded.slice(0, sep1);
  const updatedAt = decoded.slice(sep1 + 1, sep2);
  const id = decoded.slice(sep2 + 1);
  if ((pinnedBit !== '0' && pinnedBit !== '1') || !updatedAt || !id) {
    return undefined;
  }
  return { pinned: pinnedBit === '1' ? 1 : 0, updatedAt, id };
}

function likeNeedle(q: string): string {
  return `%${q.replace(/[\\%_]/g, (ch) => `\\${ch}`)}%`;
}

function catalogWhere(
  filter: ThreadListFilter,
  cursor: { pinned: number; updatedAt: string; id: string } | undefined,
): { sql: string; params: Array<string | number> } {
  const clauses: string[] = ['1=1'];
  const params: Array<string | number> = [];

  if (!filter.includeSubagents) {
    clauses.push('parent_thread_id IS NULL');
  }
  if (filter.kind === 'workspace') {
    clauses.push(SQL_WORKSPACE_KIND);
  } else if (filter.kind === 'home') {
    clauses.push(SQL_HOME_KIND);
  }
  if (filter.workspaceRoot) {
    clauses.push(`${SQL_ROOT_KEY} = ?`);
    params.push(workspaceRootKey(filter.workspaceRoot));
  }
  const q = filter.q?.trim();
  if (q) {
    clauses.push(`LOWER(title) LIKE LOWER(?) ESCAPE '\\'`);
    params.push(likeNeedle(q));
  }
  if (cursor) {
    clauses.push(
      `(pinned < ? OR (pinned = ? AND updated_at < ?) OR (pinned = ? AND updated_at = ? AND id < ?))`,
    );
    params.push(
      cursor.pinned,
      cursor.pinned,
      cursor.updatedAt,
      cursor.pinned,
      cursor.updatedAt,
      cursor.id,
    );
  }
  return { sql: clauses.join(' AND '), params };
}

type CatalogThreadRow = {
  id: string;
  title: string;
  model: string;
  pinned: number;
  created_at: string;
  updated_at: string;
  kind?: string | null;
  workspace_root?: string | null;
  parent_thread_id?: string | null;
  parent_run_id?: string | null;
  context_window_mode?: string | null;
  provider?: string | null;
};

function rowToThread(row: CatalogThreadRow): Thread {
  const kind: ThreadKind = normalizeThreadKind(row.kind);
  const provider = parseProviderId(row.provider);
  return {
    id: row.id,
    title: row.title,
    model: row.model,
    ...(provider ? { provider } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    pinned: row.pinned === 1,
    kind,
    ...(row.workspace_root ? { workspaceRoot: row.workspace_root } : {}),
    ...(row.parent_thread_id ? { parentThreadId: row.parent_thread_id } : {}),
    ...(row.parent_run_id ? { parentRunId: row.parent_run_id } : {}),
    ...(row.context_window_mode === 'model' || row.context_window_mode === 'default'
      ? { contextWindowMode: row.context_window_mode }
      : {}),
  };
}

function ensureColumn(
  db: DatabaseSync,
  table: string,
  name: string,
  ddl: string,
): void {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as {
    name: string;
  }[];
  if (cols.some((col) => col.name === name)) return;
  db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
}

/** Opens the catalog DB and session layout under an agent home (FTS search index included). */
export async function openThreadCatalog(home: string): Promise<ThreadCatalog> {
  await mkdir(path.join(home, 'sessions'), { recursive: true });
  const db = new DatabaseSync(path.join(home, 'catalog.db'));
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS threads (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL DEFAULT 'New Chat',
      model TEXT NOT NULL,
      pinned INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      last_seq INTEGER NOT NULL DEFAULT 0
    );
  `);
  ensureColumn(db, 'threads', 'kind', `kind TEXT NOT NULL DEFAULT 'home'`);
  ensureColumn(db, 'threads', 'workspace_root', `workspace_root TEXT`);
  ensureColumn(db, 'threads', 'parent_thread_id', `parent_thread_id TEXT`);
  ensureColumn(db, 'threads', 'parent_run_id', `parent_run_id TEXT`);
  ensureColumn(db, 'threads', 'context_window_mode', `context_window_mode TEXT`);
  ensureColumn(db, 'threads', 'subagent_profile', `subagent_profile TEXT`);
  ensureColumn(db, 'threads', 'provider', `provider TEXT`);
  db.exec(`
    CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
      body, thread_id UNINDEXED, seq UNINDEXED, role UNINDEXED,
      tokenize = 'unicode61'
    );
    CREATE TABLE IF NOT EXISTS search_meta (key TEXT PRIMARY KEY, value TEXT);
  `);
  db.exec(`
    UPDATE threads SET kind = 'home' WHERE kind IN ('research', '');
    UPDATE threads SET kind = 'workspace' WHERE kind = 'coding';
  `);
  return new ThreadCatalog(db);
}
