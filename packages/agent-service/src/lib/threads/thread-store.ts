import { createHash, randomUUID } from 'node:crypto';
import {
  mkdir,
  open,
  readdir,
  readFile,
  rm,
  writeFile,
} from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import {
  artifactExtension,
  dataUrlMime,
  isArtifactName,
  parseToolArtifact,
  emptyThreadPlan,
  envelopeToChatMessage,
  envelopeToUiMessage,
  isThreadPlanEmpty,
  imageSize,
  isWorkspaceKind,
  MAX_IMAGE_BYTES,
  normalizeThreadKind,
  parseThreadPlan,
  parseSnapshot,
  sameWorkspaceRoot,
  selectPlanForRewind,
  parseRunTaskRecords,
  parseThreadLastRun,
  parseQueuedMessage,
  workspaceRootKey,
  type QueuedMessage,
  type ChatMessage,
  type ContextWindowMode,
  type LedgerAppendMeta,
  type LedgerEnvelope,
  type LedgerRecord,
  type Message,
  type MessageAttachment,
  type Snapshot,
  type Thread,
  type ThreadKind,
  type ThreadSpace,
  type RunTaskRecord,
  type ThreadLastRun,
  type ThreadPlan,
  type ToolArtifact,
} from '@agent/agent-models';
import { looksLikeSecret, type SessionSearchHit } from '@agent/agent-core';

import { writeFileAtomic } from '../platform/atomic-write';

function artifactsOf(raw: unknown): ToolArtifact[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const kept = raw
    .map((item) => parseToolArtifact(item))
    .filter((item): item is ToolArtifact => item !== null);
  return kept.length > 0 ? kept : undefined;
}

const BLOB_INLINE_MAX = 8 * 1024;
/** Run task records a thread file keeps (oldest leave first); the prompt bounds what it shows. */
const TASK_RECORDS_MAX = 200;
/** HTTP list pages never return more than this, even if the client asks. */
const THREAD_PAGE_MAX = 100;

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

export type AppendInput = {
  threadId: string;
  runId: string | null;
  record: LedgerRecord;
  attachments?: MessageAttachment[];
  meta?: LedgerAppendMeta;
  skills?: { selected: string[] };
};

export class ThreadStore {
  readonly home: string;
  private readonly db: DatabaseSync;
  private readonly writers = new Map<string, Promise<unknown>>();
  /** Per-thread seq cursor. Authoritative source is the ledger tail; the catalog caches it. */
  private readonly seqs = new Map<string, number>();

  constructor(home: string, db: DatabaseSync) {
    this.home = home;
    this.db = db;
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
        `SELECT id, title, model, pinned, created_at, updated_at, kind, workspace_root, parent_thread_id, parent_run_id, context_window_mode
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
      // Sub-agent threads are hidden from sidebar by default.
      if (
        !filter?.includeSubagents &&
        thread.parentThreadId !== undefined
      ) {
        return false;
      }
      return true;
    });
  }

  /**
   * One catalog page for the chat UI. Host callers keep `listThreads` (unpaged).
   * Keyset is (pinned DESC, updated_at DESC, id DESC).
   */
  listThreadPage(filter: ThreadListFilter = {}): ThreadPage {
    const limit = clampPageLimit(filter.limit);
    const cursor = filter.cursor ? decodeThreadCursor(filter.cursor) : undefined;
    if (filter.cursor && !cursor) {
      throw new InvalidThreadCursorError();
    }

    const { sql, params } = catalogWhere(filter, cursor);
    const rows = this.db
      .prepare(
        `SELECT id, title, model, pinned, created_at, updated_at, kind, workspace_root, parent_thread_id, parent_run_id, context_window_mode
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

  /** Folder rows for the sidebar: no thread bodies. Sub-agents are excluded. */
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
           AND (kind = 'workspace' OR kind = 'coding')
         GROUP BY LOWER(REPLACE(RTRIM(RTRIM(workspace_root, '/'), char(92)), char(92), '/'))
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
        `SELECT id, title, model, pinned, created_at, updated_at, kind, workspace_root, parent_thread_id, parent_run_id, context_window_mode
         FROM threads WHERE id = ?`,
      )
      .get(id) as CatalogThreadRow | undefined;
    return row ? rowToThread(row) : undefined;
  }

  async createThread(
    model: string,
    title = 'New Chat',
    options?: {
      kind?: ThreadKind;
      workspaceRoot?: string;
      parentThreadId?: string;
      parentRunId?: string;
      /** Sub-agent profile that owns this thread (resume must match it). */
      subagentProfile?: string;
    },
  ): Promise<Thread> {
    const id = randomUUID();
    const now = new Date().toISOString();
    const dir = this.threadDir(id);
    const kind: ThreadKind = normalizeThreadKind(options?.kind);
    const workspaceRoot =
      isWorkspaceKind(kind) && options?.workspaceRoot
        ? options.workspaceRoot
        : null;
    await mkdir(path.join(dir, 'blobs'), { recursive: true });
    await writeFile(path.join(dir, 'ledger.jsonl'), '', { flag: 'wx' });

    this.db
      .prepare(
        `INSERT INTO threads (id, title, model, pinned, created_at, updated_at, last_seq, kind, workspace_root, parent_thread_id, parent_run_id, subagent_profile)
         VALUES (?, ?, ?, 0, ?, ?, 0, ?, ?, ?, ?, ?)`,
      )
      .run(
        id,
        title,
        model,
        now,
        now,
        kind,
        workspaceRoot,
        options?.parentThreadId ?? null,
        options?.parentRunId ?? null,
        options?.subagentProfile ?? null,
      );

    return {
      id,
      title,
      model,
      createdAt: now,
      updatedAt: now,
      pinned: false,
      kind,
      ...(workspaceRoot ? { workspaceRoot } : {}),
      ...(options?.parentThreadId ? { parentThreadId: options.parentThreadId } : {}),
      ...(options?.parentRunId ? { parentRunId: options.parentRunId } : {}),
    };
  }

  updateThread(
    id: string,
    changes: {
      title?: string;
      model?: string;
      pinned?: boolean;
      kind?: ThreadKind;
      workspaceRoot?: string | null;
      contextWindowMode?: ContextWindowMode;
    },
  ): Thread | undefined {
    const current = this.getThread(id);
    if (!current) return undefined;
    if (changes.contextWindowMode !== undefined) {
      this.db
        .prepare(`UPDATE threads SET context_window_mode = ? WHERE id = ?`)
        .run(changes.contextWindowMode, id);
    }

    const title = changes.title ?? current.title;
    const model = changes.model ?? current.model;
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
        `UPDATE threads SET title = ?, model = ?, pinned = ?, kind = ?, workspace_root = ? WHERE id = ?`,
      )
      .run(title, model, pinned, kind, workspaceRoot, id);

    return this.getThread(id);
  }

  /** Profile recorded for a sub-agent thread, if any. */
  subagentProfile(id: string): string | undefined {
    const row = this.db
      .prepare(`SELECT subagent_profile FROM threads WHERE id = ?`)
      .get(id) as { subagent_profile?: string | null } | undefined;
    return row?.subagent_profile ?? undefined;
  }

  /**
   * Delete sub-agent threads of `parentThreadId` (all, or those `select`
   * accepts), recursively. Children never outlive the run rows that made them.
   */
  async deleteChildThreads(
    parentThreadId: string,
    select?: (child: { parentRunId?: string; createdAt: string }) => boolean,
  ): Promise<void> {
    const rows = this.db
      .prepare(`SELECT id, parent_run_id, created_at FROM threads WHERE parent_thread_id = ?`)
      .all(parentThreadId) as {
      id: string;
      parent_run_id?: string | null;
      created_at: string;
    }[];
    for (const row of rows) {
      if (
        select &&
        !select({
          ...(row.parent_run_id ? { parentRunId: row.parent_run_id } : {}),
          createdAt: row.created_at,
        })
      ) {
        continue;
      }
      await this.deleteThread(row.id);
    }
  }

  async deleteThread(id: string): Promise<boolean> {
    if (!this.getThread(id)) return false;
    await this.deleteChildThreads(id);
    await rm(this.threadDir(id), { recursive: true, force: true });
    this.db.prepare(`DELETE FROM threads WHERE id = ?`).run(id);
    this.db.prepare(`DELETE FROM messages_fts WHERE thread_id = ?`).run(id);
    this.writers.delete(id);
    this.seqs.delete(id);
    return true;
  }

  append(input: AppendInput): Promise<LedgerEnvelope> {
    return this.serialize(input.threadId, () => this.appendUnlocked(input));
  }

  async readLedger(threadId: string, fromSeq = 0): Promise<LedgerEnvelope[]> {
    const { envelopes } = await this.loadLedger(threadId);
    return fromSeq > 0
      ? envelopes.filter((envelope) => envelope.seq >= fromSeq)
      : envelopes;
  }

  async readBlob(threadId: string, sha256: string): Promise<Buffer> {
    return readFile(path.join(this.threadDir(threadId), 'blobs', sha256));
  }

  /** A text blob, or the [offset, offset + length) slice of it (the loop's readBlob). */
  async readBlobText(
    threadId: string,
    sha256: string,
    offset?: number,
    length?: number,
  ): Promise<string> {
    const text = (await this.readBlob(threadId, sha256)).toString('utf8');
    if (offset === undefined && length === undefined) return text;
    const start = offset ?? 0;
    return text.slice(start, length === undefined ? undefined : start + length);
  }

  rewind(threadId: string, keepThroughSeq: number): Promise<void> {
    return this.serialize(threadId, () =>
      this.rewindUnlocked(threadId, keepThroughSeq),
    );
  }

  async hydrateToolContent(
    threadId: string,
    envelope: LedgerEnvelope,
  ): Promise<string | undefined> {
    if (!envelope.contentBlob) return undefined;
    const buf = await this.readBlob(threadId, envelope.contentBlob);
    return buf.toString('utf8');
  }

  /** Inline blob bodies so assembleContext can stub from live content. */
  async hydrateEnvelopes(threadId: string): Promise<LedgerEnvelope[]> {
    const envelopes = await this.readLedger(threadId, 0);
    const hydrated: LedgerEnvelope[] = [];
    for (const envelope of envelopes) {
      const toolContent = await this.hydrateToolContent(threadId, envelope);
      if (!toolContent || envelope.record.role !== 'tool') {
        hydrated.push(envelope);
        continue;
      }
      hydrated.push({
        ...envelope,
        record: { ...envelope.record, content: toolContent },
      });
    }
    return hydrated;
  }

  async toChatMessages(threadId: string): Promise<ChatMessage[]> {
    const envelopes = await this.readLedger(threadId, 0);
    const messages: ChatMessage[] = [];
    for (const envelope of envelopes) {
      const toolContent = await this.hydrateToolContent(threadId, envelope);
      const message = toolContent
        ? envelopeToChatMessage(envelope, toolContent)
        : envelopeToChatMessage(envelope);
      if (message) messages.push(message);
    }
    return messages;
  }

  async toUiMessages(threadId: string): Promise<Message[]> {
    const envelopes = await this.readLedger(threadId, 0);
    const messages: Message[] = [];
    for (const envelope of envelopes) {
      const toolContent = await this.hydrateToolContent(threadId, envelope);
      const message = toolContent
        ? envelopeToUiMessage(envelope, toolContent)
        : envelopeToUiMessage(envelope);
      if (message) messages.push(message);
    }
    return messages;
  }

  /**
   * Keyword search over user and assistant text of top-level threads
   * (session_search). Tool output is never indexed. Each word is quoted, so
   * FTS syntax in the query is matched literally; words are OR-ed and the
   * best matches (bm25) come first.
   */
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

  /**
   * Index every existing ledger once (threads written before the search
   * index existed). Runs in the background at startup; marks itself done.
   */
  async backfillSearchIndex(): Promise<void> {
    const done = this.db
      .prepare(`SELECT value FROM search_meta WHERE key = 'backfilled'`)
      .get() as { value?: string } | undefined;
    if (done?.value) return;
    const ids = this.db.prepare(`SELECT id FROM threads`).all() as Array<{ id: string }>;
    for (const { id } of ids) {
      const envelopes = await this.readLedger(id, 0);
      this.db.prepare(`DELETE FROM messages_fts WHERE thread_id = ?`).run(id);
      for (const envelope of envelopes) this.indexForSearch(envelope);
    }
    this.db
      .prepare(`INSERT OR REPLACE INTO search_meta (key, value) VALUES ('backfilled', ?)`)
      .run(new Date().toISOString());
  }

  /** User and assistant text only; skipped when it looks like it holds a secret. */
  private indexForSearch(envelope: LedgerEnvelope): void {
    const { record } = envelope;
    if (record.role !== 'user' && record.role !== 'assistant') return;
    const text = typeof record.content === 'string' ? record.content.trim() : '';
    if (!text || looksLikeSecret(text)) return;
    this.db
      .prepare(`INSERT INTO messages_fts (body, thread_id, seq, role) VALUES (?, ?, ?, ?)`)
      .run(text, envelope.threadId, envelope.seq, record.role);
  }

  lastUserSeq(envelopes: LedgerEnvelope[]): number | undefined {
    for (let i = envelopes.length - 1; i >= 0; i--) {
      if (envelopes[i].record.role === 'user') return envelopes[i].seq;
    }
    return undefined;
  }

  /**
   * Fold the seq cursor from the ledger tail (authoritative) into memory and
   * the catalog cache. Repairs a torn tail line — safe because callers hold
   * this thread's write queue.
   */
  private async ensureSeq(threadId: string): Promise<void> {
    if (this.seqs.has(threadId)) return;
    const { envelopes, torn } = await this.loadLedger(threadId);
    if (torn) await this.rewriteLedger(threadId, envelopes);
    const tail = envelopes.at(-1)?.seq ?? 0;
    this.seqs.set(threadId, tail);
    this.db
      .prepare(`UPDATE threads SET last_seq = ? WHERE id = ?`)
      .run(tail, threadId);
  }

  /**
   * Parse the ledger. A crash mid-append can tear the last line; reads skip
   * it and the append path repairs it under the per-thread write queue.
   */
  private async loadLedger(
    threadId: string,
  ): Promise<{ envelopes: LedgerEnvelope[]; torn: boolean }> {
    const raw = await readFile(this.ledgerPath(threadId), 'utf8').catch(
      () => '',
    );
    const envelopes: LedgerEnvelope[] = [];
    for (const line of raw.split('\n')) {
      if (!line) continue;
      try {
        const envelope = JSON.parse(line) as LedgerEnvelope;
        const artifacts = artifactsOf(envelope.artifacts);
        if (artifacts) envelope.artifacts = artifacts;
        else delete envelope.artifacts;
        envelopes.push(envelope);
      } catch {
        return { envelopes, torn: true };
      }
    }
    return { envelopes, torn: false };
  }

  /** Replace the ledger file with exactly these envelopes (atomic tmp+rename). */
  private async rewriteLedger(
    threadId: string,
    envelopes: LedgerEnvelope[],
  ): Promise<void> {
    const body = envelopes
      .map((envelope) => JSON.stringify(envelope))
      .join('\n');
    await writeFileAtomic(this.ledgerPath(threadId), body.length > 0 ? `${body}\n` : '');
  }

  private serialize<T>(threadId: string, work: () => Promise<T>): Promise<T> {
    const previous = this.writers.get(threadId) ?? Promise.resolve();
    const next = previous.then(work, work);
    this.writers.set(
      threadId,
      next.then(
        () => undefined,
        () => undefined,
      ),
    );
    return next;
  }

  private async appendUnlocked(input: AppendInput): Promise<LedgerEnvelope> {
    if (!this.getThread(input.threadId)) {
      throw new Error(`Thread not found: ${input.threadId}`);
    }

    await this.ensureSeq(input.threadId);
    const seq = (this.seqs.get(input.threadId) ?? 0) + 1;

    let record = input.record;
    let contentBlob: string | undefined;

    if (record.role === 'tool' && record.content.length > BLOB_INLINE_MAX) {
      contentBlob = await this.putBlob(input.threadId, record.content);
      record = {
        ...record,
        content: `(full result in blob sha256:${contentBlob})`,
      };
    }

    const artifacts = artifactsOf(input.meta?.artifacts);
    const envelope: LedgerEnvelope = {
      v: 1,
      seq,
      ts: new Date().toISOString(),
      threadId: input.threadId,
      runId: input.runId,
      record,
      ...(contentBlob ? { contentBlob } : {}),
      ...(input.attachments?.length ? { attachments: input.attachments } : {}),
      ...(input.meta?.durationMs != null
        ? { durationMs: input.meta.durationMs }
        : {}),
      ...(input.meta?.runDurationMs != null
        ? { runDurationMs: input.meta.runDurationMs }
        : {}),
      ...(input.meta?.toolOutcome ? { toolOutcome: input.meta.toolOutcome } : {}),
      ...(input.meta?.webTrust ? { webTrust: input.meta.webTrust } : {}),
      ...(artifacts ? { artifacts } : {}),
      ...(input.meta?.messageId ? { messageId: input.meta.messageId } : {}),
      ...(input.skills ? { skills: input.skills } : {}),
    };

    try {
      await appendLineDurable(
        this.ledgerPath(input.threadId),
        `${JSON.stringify(envelope)}\n`,
      );
    } catch (error) {
      // A failed append can leave a torn line; drop it so the next append
      // (or a restart) sees a clean tail. Rethrow after repair.
      const { envelopes } = await this.loadLedger(input.threadId);
      await this.rewriteLedger(input.threadId, envelopes);
      throw error;
    }
    this.seqs.set(input.threadId, seq);

    this.db
      .prepare(
        `UPDATE threads SET last_seq = ?, updated_at = ? WHERE id = ?`,
      )
      .run(envelope.seq, envelope.ts, input.threadId);
    this.indexForSearch(envelope);

    return envelope;
  }

  private async rewindUnlocked(
    threadId: string,
    keepThroughSeq: number,
  ): Promise<void> {
    if (!this.getThread(threadId)) {
      throw new Error(`Thread not found: ${threadId}`);
    }
    const all = (await this.loadLedger(threadId)).envelopes;
    const kept = all.filter((envelope) => envelope.seq <= keepThroughSeq);
    // Sub-agent threads go with the run rows that started them. A run cut in
    // the middle keeps the children created up to its last kept row.
    const lastKeptTs = new Map<string, string>();
    for (const envelope of kept) {
      if (envelope.runId) lastKeptTs.set(envelope.runId, envelope.ts);
    }
    const touchedRuns = new Set(
      all
        .filter((envelope) => envelope.seq > keepThroughSeq && envelope.runId)
        .map((envelope) => envelope.runId as string),
    );
    await this.rewriteLedger(threadId, kept);
    await this.sweepArtifacts(threadId, kept);
    this.db
      .prepare(`DELETE FROM messages_fts WHERE thread_id = ? AND seq > ?`)
      .run(threadId, keepThroughSeq);
    if (touchedRuns.size > 0) {
      await this.deleteChildThreads(threadId, (child) => {
        if (!child.parentRunId || !touchedRuns.has(child.parentRunId)) return false;
        const cut = lastKeptTs.get(child.parentRunId);
        return cut === undefined || child.createdAt > cut;
      });
    }
    const now = new Date().toISOString();
    const lastSeq = kept.at(-1)?.seq ?? 0;
    this.seqs.set(threadId, lastSeq);
    this.db
      .prepare(
        `UPDATE threads SET last_seq = ?, updated_at = ? WHERE id = ?`,
      )
      .run(lastSeq, now, threadId);
    await this.invalidateSnapshot(threadId, keepThroughSeq);
    await this.restorePlanAfterRewind(threadId, keepThroughSeq);
    // The cut run's "ended early" note would tell the next run to resume from
    // a handoff that no longer exists.
    const lastRun = await this.readLastRun(threadId);
    if (lastRun && touchedRuns.has(lastRun.runId)) {
      await rm(this.lastRunPath(threadId), { force: true });
    }
    // A cut run's findings describe work the thread no longer has.
    await this.dropTaskRecords(threadId, touchedRuns);
  }

  private async readJsonFile<T>(
    filePath: string,
    parse: (raw: unknown) => T,
    fallback: T,
  ): Promise<T> {
    try {
      const raw = await readFile(filePath, 'utf8');
      return parse(JSON.parse(raw));
    } catch (error) {
      const err = error as NodeJS.ErrnoException;
      if (err.code === 'ENOENT' || error instanceof SyntaxError) return fallback;
      throw error;
    }
  }

  async readSnapshot(threadId: string): Promise<Snapshot | null> {
    return this.readJsonFile(this.snapshotPath(threadId), parseSnapshot, null);
  }

  async writeSnapshot(threadId: string, snapshot: Snapshot): Promise<void> {
    await writeFile(
      this.snapshotPath(threadId),
      `${JSON.stringify(snapshot, null, 2)}\n`,
      'utf8',
    );
  }

  async deleteSnapshot(threadId: string): Promise<void> {
    await rm(this.snapshotPath(threadId), { force: true });
  }

  async readLastRun(threadId: string): Promise<ThreadLastRun | null> {
    return this.readJsonFile(this.lastRunPath(threadId), parseThreadLastRun, null);
  }

  async writeLastRun(threadId: string, lastRun: ThreadLastRun): Promise<void> {
    await writeFile(
      this.lastRunPath(threadId),
      `${JSON.stringify(lastRun, null, 2)}\n`,
      'utf8',
    );
  }

  /** The message waiting for this thread's run to end, or null. */
  async readQueued(threadId: string): Promise<QueuedMessage | null> {
    return this.readJsonFile(this.queuedPath(threadId), parseQueuedMessage, null);
  }

  /** Replace the queued message (atomic), or remove it with null. */
  async writeQueued(threadId: string, queued: QueuedMessage | null): Promise<void> {
    const target = this.queuedPath(threadId);
    if (!queued) {
      await rm(target, { force: true });
      return;
    }
    await writeFileAtomic(target, `${JSON.stringify(queued)}\n`);
  }

  /** Task records of this thread's runs, oldest first (see RunTaskRecord). */
  async readTaskRecords(threadId: string): Promise<RunTaskRecord[]> {
    return this.readJsonFile(this.taskRecordsPath(threadId), parseRunTaskRecords, []);
  }

  /**
   * Store one run's task record (a re-run of the same id replaces it). The
   * oldest records leave past TASK_RECORDS_MAX runs; the prompt bounds what
   * it shows anyway, this only bounds the file.
   */
  async appendTaskRecord(threadId: string, record: RunTaskRecord): Promise<void> {
    const records = (await this.readTaskRecords(threadId)).filter((entry) => entry.runId !== record.runId);
    records.push(record);
    await writeFile(
      this.taskRecordsPath(threadId),
      `${JSON.stringify(records.slice(-TASK_RECORDS_MAX), null, 2)}\n`,
      'utf8',
    );
  }

  private async dropTaskRecords(threadId: string, runIds: Set<string>): Promise<void> {
    if (runIds.size === 0) return;
    const records = await this.readTaskRecords(threadId);
    const kept = records.filter((record) => !runIds.has(record.runId));
    if (kept.length === records.length) return;
    await writeFile(this.taskRecordsPath(threadId), `${JSON.stringify(kept, null, 2)}\n`, 'utf8');
  }

  async readPlan(threadId: string): Promise<ThreadPlan> {
    return this.readJsonFile(
      this.planPath(threadId),
      (raw) => parseThreadPlan(raw, threadId),
      emptyThreadPlan(threadId),
    );
  }

  async writePlan(threadId: string, plan: ThreadPlan): Promise<ThreadPlan> {
    return this.serialize(threadId, () => this.writePlanUnlocked(threadId, plan));
  }

  private async writePlanUnlocked(
    threadId: string,
    plan: ThreadPlan,
  ): Promise<ThreadPlan> {
    await this.ensureSeq(threadId);
    // Next ledger seq is the tool row that will be appended after execute.
    const ledgerSeq = (this.seqs.get(threadId) ?? 0) + 1;
    const next: ThreadPlan = {
      ...plan,
      threadId,
      updatedAt: new Date().toISOString(),
      ledgerSeq,
    };
    const revisions = await this.readPlanLog(threadId);
    if (revisions.length === 0) {
      const existing = await this.readPlan(threadId);
      if (!isThreadPlanEmpty(existing)) {
        revisions.push({
          ...existing,
          ledgerSeq: existing.ledgerSeq ?? 0,
        });
      }
    }
    revisions.push(next);
    const oldestLedgerSeq =
      (await this.loadLedger(threadId)).envelopes[0]?.seq ?? 0;
    const kept = revisions.filter(
      (revision) => (revision.ledgerSeq ?? 0) >= oldestLedgerSeq,
    );
    await this.writePlanFiles(threadId, next, kept);
    return next;
  }

  private async restorePlanAfterRewind(
    threadId: string,
    keepThroughSeq: number,
  ): Promise<void> {
    const revisions = await this.readPlanLog(threadId);
    if (revisions.length === 0) return;
    const restored = selectPlanForRewind(
      revisions,
      keepThroughSeq,
      threadId,
    );
    const kept = revisions.filter(
      (revision) => (revision.ledgerSeq ?? 0) <= keepThroughSeq,
    );
    await this.writePlanFiles(threadId, restored, kept);
  }

  private async readPlanLog(threadId: string): Promise<ThreadPlan[]> {
    return this.readJsonFile(
      this.planLogPath(threadId),
      (raw) => (Array.isArray(raw) ? raw.map((item) => parseThreadPlan(item, threadId)) : []),
      [],
    );
  }

  private async writePlanFiles(
    threadId: string,
    plan: ThreadPlan,
    revisions: ThreadPlan[],
  ): Promise<void> {
    await writeFile(
      this.planPath(threadId),
      `${JSON.stringify(plan, null, 2)}\n`,
      'utf8',
    );
    await writeFile(
      this.planLogPath(threadId),
      `${JSON.stringify(revisions, null, 2)}\n`,
      'utf8',
    );
  }

  private async invalidateSnapshot(
    threadId: string,
    keepThroughSeq: number,
  ): Promise<void> {
    const snapshot = await this.readSnapshot(threadId);
    if (!snapshot) return;
    if (keepThroughSeq < snapshot.throughSeq) {
      await this.deleteSnapshot(threadId);
    }
  }

  async putBlob(threadId: string, text: string): Promise<string> {
    const bytes = Buffer.from(text, 'utf8');
    const sha = createHash('sha256').update(bytes).digest('hex');
    const dest = path.join(this.threadDir(threadId), 'blobs', sha);
    await mkdir(path.dirname(dest), { recursive: true });
    try {
      await writeFile(dest, bytes, { flag: 'wx' });
    } catch (error) {
      const err = error as NodeJS.ErrnoException;
      if (err.code !== 'EEXIST') throw error;
    }
    return sha;
  }

  /**
   * Store an image a tool made for the user (a screenshot) as a file of the
   * thread, named by what it holds. Null when it is not a base64 image this
   * chat can show, or is over MAX_IMAGE_BYTES.
   */
  async putImage(threadId: string, dataUrl: string): Promise<ToolArtifact | null> {
    const mime = dataUrlMime(dataUrl);
    const extension = mime ? artifactExtension(mime) : null;
    if (!mime || !extension || !dataUrl.startsWith(`data:${mime};base64,`)) {
      return null;
    }
    const bytes = Buffer.from(dataUrl.slice(dataUrl.indexOf(',') + 1), 'base64');
    if (bytes.length === 0 || bytes.length > MAX_IMAGE_BYTES) return null;
    const sha = createHash('sha256').update(bytes).digest('hex');
    const dir = path.join(this.threadDir(threadId), 'artifacts');
    await mkdir(dir, { recursive: true });
    try {
      await writeFile(path.join(dir, `${sha}.${extension}`), bytes, {
        flag: 'wx',
      });
    } catch (error) {
      const err = error as NodeJS.ErrnoException;
      if (err.code !== 'EEXIST') throw error;
    }
    const size = imageSize(bytes);
    return {
      name: `${sha}.${extension}`,
      kind: 'image',
      mime,
      bytes: bytes.length,
      ...(size ? { width: size.width, height: size.height } : {}),
    };
  }

  async readArtifact(threadId: string, name: string): Promise<Buffer | null> {
    if (!isArtifactName(name)) return null;
    try {
      return await readFile(path.join(this.threadDir(threadId), 'artifacts', name));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
  }

  /**
   * Remove artifact files that no row of the ledger names: a rewind cut
   * their rows, or their call never got one (a crash, a cancel).
   */
  async sweepArtifacts(
    threadId: string,
    kept: LedgerEnvelope[],
  ): Promise<void> {
    const dir = path.join(this.threadDir(threadId), 'artifacts');
    const names = await readdir(dir).catch(() => null);
    if (!names) return;
    const named = new Set(
      kept.flatMap((envelope) => envelope.artifacts ?? []).map((artifact) => artifact.name),
    );
    for (const name of names) {
      if (!named.has(name)) await rm(path.join(dir, name), { force: true });
    }
  }

  /** Per-thread JSONL traces (one file per run), read by the future eval app. */
  traceDir(threadId: string): string {
    return path.join(this.threadDir(threadId), 'traces');
  }

  private threadDir(threadId: string): string {
    return path.join(this.home, 'sessions', threadId);
  }

  private ledgerPath(threadId: string): string {
    return path.join(this.threadDir(threadId), 'ledger.jsonl');
  }

  private snapshotPath(threadId: string): string {
    return path.join(this.threadDir(threadId), 'snapshot.json');
  }

  private planPath(threadId: string): string {
    return path.join(this.threadDir(threadId), 'plan.json');
  }

  private planLogPath(threadId: string): string {
    return path.join(this.threadDir(threadId), 'plan-log.json');
  }

  private lastRunPath(threadId: string): string {
    return path.join(this.threadDir(threadId), 'last-run.json');
  }

  private queuedPath(threadId: string): string {
    return path.join(this.threadDir(threadId), 'queued.json');
  }

  private taskRecordsPath(threadId: string): string {
    return path.join(this.threadDir(threadId), 'task-records.json');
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

/** Match workspaceRootKey() in SQL: lower, strip trailing / or \, backslash → slash. */
const SQL_ROOT_KEY = `LOWER(REPLACE(RTRIM(RTRIM(workspace_root, '/'), char(92)), char(92), '/'))`;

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
    clauses.push(`(kind = 'workspace' OR kind = 'coding')`);
  } else if (filter.kind === 'home') {
    clauses.push(`(kind IS NULL OR kind = 'home' OR kind = 'research')`);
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
};

function rowToThread(row: CatalogThreadRow): Thread {
  const kind: ThreadKind = normalizeThreadKind(row.kind);
  return {
    id: row.id,
    title: row.title,
    model: row.model,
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

async function appendLineDurable(filePath: string, line: string): Promise<void> {
  const fh = await open(filePath, 'a');
  try {
    await fh.write(line);
    await fh.datasync();
  } finally {
    await fh.close();
  }
}

export async function openThreadStore(home: string): Promise<ThreadStore> {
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
  // Session search: user/assistant text only. A virtual FTS5 table, so it is
  // rebuilt from the ledgers (backfillSearchIndex) rather than migrated.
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
  return new ThreadStore(home, db);
}
