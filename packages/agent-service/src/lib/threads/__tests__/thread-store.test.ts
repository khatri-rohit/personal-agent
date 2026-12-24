import { appendFile, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createPlanTools } from '@agent/agent-core';
import {
  planOfRun,
  sameWorkspaceRoot,
  type RunTaskRecord,
  type Thread,
} from '@agent/agent-models';

import { openThreadStore, type ThreadStore } from '../thread-store';

let home: string;
let store: ThreadStore;

beforeAll(async () => {
  home = await mkdtemp(path.join(os.tmpdir(), 'thread-store-'));
  store = await openThreadStore(home);
});

afterAll(async () => {
  store.close();
  await rm(home, { recursive: true, force: true });
});

const record = (runId: string, claim: string): RunTaskRecord => ({
  runId,
  finishedAt: '2026-11-14T00:00:00.000Z',
  findings: [
    { claim, evidence: 'src/a.ts:1', iteration: 1, verification: 'verified' },
  ],
  openQuestions: [],
});

describe('a catalog from before providers were saved', () => {
  it('opens, says nothing about the provider, and keeps one from then on', async () => {
    const old = await mkdtemp(path.join(os.tmpdir(), 'old-catalog-'));
    const db = new DatabaseSync(path.join(old, 'catalog.db'));
    db.exec(`
      CREATE TABLE threads (id TEXT PRIMARY KEY, title TEXT NOT NULL, model TEXT NOT NULL, pinned INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL, updated_at TEXT NOT NULL, last_seq INTEGER NOT NULL DEFAULT 0);
      INSERT INTO threads (id, title, model, created_at, updated_at) VALUES ('t', 'Old', 'glm-5.2', '2026-01-01', '2026-01-01');
    `);
    db.close();
    const opened = await openThreadStore(old);
    expect(opened.getThread('t')).toMatchObject({ model: 'glm-5.2' });
    expect(opened.getThread('t')).not.toHaveProperty('provider');
    opened.updateThread('t', { model: 'llama', provider: 'local' });
    expect(opened.getThread('t')).toMatchObject({ model: 'llama', provider: 'local' });
    opened.close();
    await rm(old, { recursive: true, force: true });
  });
});

describe('catalog pages', () => {
  it('returns hasMore and a cursor, then the rest, without repeating ids', async () => {
    const stamp = Date.now();
    const made: Thread[] = [];
    for (let i = 0; i < 5; i += 1) {
      made.push(await store.createThread('m', `page-${stamp}-${i}`));
    }
    const first = store.listThreadPage({ kind: 'home', limit: 2 });
    expect(first.threads).toHaveLength(2);
    expect(first.hasMore).toBe(true);
    expect(first.nextCursor).toBeTruthy();
    const second = store.listThreadPage({
      kind: 'home',
      limit: 2,
      cursor: first.nextCursor ?? undefined,
    });
    const ids = [...first.threads, ...second.threads].map(
      (thread) => thread.id,
    );
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.some((id) => made.some((thread) => thread.id === id))).toBe(
      true,
    );
  });

  it('lists workspace folders without thread rows', async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'thread-space-'));
    try {
      await store.createThread('m', 'ws-one', {
        kind: 'workspace',
        workspaceRoot: root,
      });
      const spaces = store.listThreadSpaces();
      expect(
        spaces.some(
          (space) =>
            sameWorkspaceRoot(space.workspaceRoot, root) &&
            space.threadCount >= 1,
        ),
      ).toBe(true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe('screenshots kept for the user', () => {
  const PNG =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

  it('is a file of the thread, named on its row, and the ledger holds no image bytes', async () => {
    const thread = await store.createThread('m');
    const artifact = await store.putImage(thread.id, PNG);
    if (!artifact) throw new Error('the PNG was not kept');
    expect(artifact).toMatchObject({ kind: 'image', mime: 'image/png' });
    expect(artifact.name).toMatch(/^[0-9a-f]{64}\.png$/);
    expect(artifact.bytes).toBe(
      Buffer.from(PNG.slice(PNG.indexOf(',') + 1), 'base64').length,
    );
    const file = await store.readArtifact(thread.id, artifact.name);
    expect(file).not.toBeNull();
    expect(file?.length).toBe(artifact.bytes);
    expect(file?.subarray(1, 4).toString('latin1')).toBe('PNG');

    await store.append({
      threadId: thread.id,
      runId: 'r1',
      record: { role: 'tool', tool_call_id: 'c1', content: 'browser_take_screenshot: done.' },
      meta: { artifacts: [artifact] },
    });
    const messages = await store.toUiMessages(thread.id);
    expect(messages[0]?.artifacts?.[0]?.name).toBe(artifact?.name);
    const raw = await readFile(path.join(home, 'sessions', thread.id, 'ledger.jsonl'), 'utf8');
    expect(raw).not.toContain('base64');
  });

  it('is refused when it is not a base64 image or is too large, and a rewind removes a file no row names', async () => {
    const thread = await store.createThread('m');
    expect(await store.putImage(thread.id, 'data:text/plain;base64,aGVsbG8=')).toBeNull();
    expect(
      await store.putImage(thread.id, `data:image/png;base64,${'A'.repeat(5_600_000)}`),
    ).toBeNull();

    const kept = await store.putImage(thread.id, PNG);
    if (!kept) throw new Error('the PNG was not kept');
    await store.append({
      threadId: thread.id,
      runId: null,
      record: { role: 'user', content: 'one' },
    });
    await store.append({
      threadId: thread.id,
      runId: 'r1',
      record: { role: 'tool', tool_call_id: 'c1', content: 'done' },
      meta: { artifacts: [kept] },
    });
    await store.putImage(thread.id, 'data:image/png;base64,aGVsbG8=');
    await store.rewind(thread.id, 2);
    const dir = path.join(home, 'sessions', thread.id, 'artifacts');
    expect((await readdir(dir)).sort()).toEqual([kept.name]);
  });

  it('removes a file no row names when the next run starts', async () => {
    const thread = await store.createThread('m');
    const kept = await store.putImage(thread.id, PNG);
    if (!kept) throw new Error('the PNG was not kept');
    await store.append({
      threadId: thread.id,
      runId: 'r1',
      record: { role: 'tool', tool_call_id: 'c1', content: 'done' },
      meta: { artifacts: [kept] },
    });
    await store.putImage(thread.id, 'data:image/png;base64,aGVsbG8=');
    await store.sweepArtifacts(thread.id, await store.readLedger(thread.id, 0));
    const dir = path.join(home, 'sessions', thread.id, 'artifacts');
    expect((await readdir(dir)).sort()).toEqual([kept.name]);
  });

  it('drops a ledger artifact that is not a file name, and refuses a path', async () => {
    const thread = await store.createThread('m');
    await appendFile(
      path.join(home, 'sessions', thread.id, 'ledger.jsonl'),
      `${JSON.stringify({
        v: 1,
        seq: 1,
        ts: '2026-01-01T00:00:00.000Z',
        threadId: thread.id,
        runId: 'r1',
        record: { role: 'tool', tool_call_id: 'c1', content: 'done' },
        artifacts: [
          { name: '../ledger.jsonl', kind: 'image', mime: 'image/png', bytes: 1 },
        ],
      })}\n`,
    );
    const messages = await store.toUiMessages(thread.id);
    expect(messages[0]?.artifacts).toBeUndefined();
    expect(await store.readArtifact(thread.id, '../ledger.jsonl')).toBeNull();
  });
});

describe('task records', () => {
  it('keeps one record per run, oldest first, and a re-run of the same id replaces it', async () => {
    const thread = await store.createThread('m');
    await store.appendTaskRecord(thread.id, record('r1', 'first'));
    await store.appendTaskRecord(thread.id, record('r2', 'second'));
    await store.appendTaskRecord(thread.id, record('r1', 'first again'));
    const records = await store.readTaskRecords(thread.id);
    expect(
      records.map((entry) => `${entry.runId}:${entry.findings[0]!.claim}`),
    ).toEqual(['r2:second', 'r1:first again']);
  });

  it('drops the records of runs a rewind cuts', async () => {
    const thread = await store.createThread('m');
    await store.append({
      threadId: thread.id,
      runId: null,
      record: { role: 'user', content: 'one' },
    });
    await store.append({
      threadId: thread.id,
      runId: 'r1',
      record: { role: 'assistant', content: 'answer one' },
    });
    await store.append({
      threadId: thread.id,
      runId: null,
      record: { role: 'user', content: 'two' },
    });
    await store.append({
      threadId: thread.id,
      runId: 'r2',
      record: { role: 'assistant', content: 'answer two' },
    });
    await store.appendTaskRecord(thread.id, record('r1', 'kept'));
    await store.appendTaskRecord(thread.id, record('r2', 'cut'));
    await store.rewind(thread.id, 2);
    expect(
      (await store.readTaskRecords(thread.id)).map((entry) => entry.runId),
    ).toEqual(['r1']);
  });

  it('reads an empty list for a thread with no records', async () => {
    const thread = await store.createThread('m');
    expect(await store.readTaskRecords(thread.id)).toEqual([]);
  });
});

describe('the plan after a retry', () => {
  it('is as the request found it, and the next run has taken nothing on', async () => {
    const { id } = await store.createThread('m');
    const say = (role: 'user' | 'assistant', content: string) =>
      store.append({ threadId: id, runId: null, record: { role, content } });
    const [, todo] = createPlanTools({
      read: () => store.readPlan(id),
      write: (plan) => store.writePlan(id, plan),
    });
    const call = (runId: string, args: Record<string, unknown>) =>
      todo.execute(args, {
        runId,
        threadId: id,
        origin: 'eval',
        signal: new AbortController().signal,
      });

    await say('user', 'plan it');
    await call('r1', { merge: false, todos: [{ content: 'Phase 1' }] });
    await say('assistant', 'planned');
    const kept = (await say('assistant', 'done')).seq;
    await say('user', 'go');
    await call('r2', { start: 't1', scope: { label: 'All', all: true } });
    await say('assistant', 'working');
    expect(planOfRun(await store.readPlan(id), 'r2')?.todos).toHaveLength(1);

    await store.rewind(id, kept);
    const plan = await store.readPlan(id);
    expect(plan.todos).toMatchObject([{ id: 't1', status: 'pending' }]);
    expect(plan.scope).toBeUndefined();
    expect(planOfRun(plan, 'r3')).toBeNull();
  });
});
