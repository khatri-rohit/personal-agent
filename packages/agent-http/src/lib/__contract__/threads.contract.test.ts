/**
 * Contract: /api/agent/threads* and /workspace/pick (threads.routes.ts).
 * The native folder dialog is replaced; everything else is the real store.
 */
import { writeFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

import { CHECKPOINT_NOT_COVERED, HOME_MODE } from '@agent/agent-models';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { bootContractApp, type ContractApp } from './harness';

import type { PickFolderResult } from '../threads/threads.routes';

const execFileAsync = promisify(execFile);

const picker: { next: PickFolderResult } = { next: { ok: false, reason: 'cancelled' } };

let api: ContractApp;
let folder: string;
let browser: ContractApp['browser'];

beforeAll(async () => {
  api = await bootContractApp({}, { pickFolder: async () => picker.next });
  browser = api.browser;
  folder = await mkdtemp(path.join(os.tmpdir(), 'agent-contract-ws-'));
  await writeFile(path.join(folder, 'a.txt'), 'a\n');
});
afterAll(async () => {
  await api.close();
  await rm(folder, { recursive: true, force: true });
});

const post = (url: string, body: unknown, headers: Record<string, string> = api.auth) =>
  request(api.app).post(url).set(headers).send(body as object);

describe('POST /threads', () => {
  it('creates a home thread with defaults', async () => {
    const res = await post('/api/agent/threads', {});
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ title: 'New Chat', kind: 'home', model: HOME_MODE.model });
    expect(typeof res.body.id).toBe('string');
  });

  it('keeps a given title and model', async () => {
    const res = await post('/api/agent/threads', { title: '  Plan  ', model: ' m1 ' });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ title: 'Plan', model: 'm1' });
  });

  it('keeps its provider with its model, and ignores a provider it does not know', async () => {
    const made = await post('/api/agent/threads', { model: 'm1', provider: 'local' });
    expect(made.body.provider).toBe('local');
    const url = `/api/agent/threads/${made.body.id}`;
    const patch = (body: object) => request(api.app).patch(url).set(api.auth).send(body);
    expect((await patch({ title: 'Renamed' })).body.provider).toBe('local');
    expect((await patch({ model: 'm2', provider: 'cloud' })).body).toMatchObject({ model: 'm2', provider: 'cloud' });
    expect((await patch({ provider: 'nope' })).body.provider).toBe('cloud');
    expect((await post('/api/agent/threads', { provider: 'nope' })).body.provider).toBeUndefined();
  });

  it('requires an existing directory for a workspace thread', async () => {
    expect((await post('/api/agent/threads', { kind: 'workspace' })).body.error).toBe(
      'workspaceRoot is required for workspace threads',
    );
    const missing = await post('/api/agent/threads', { kind: 'workspace', workspaceRoot: path.join(folder, 'nope') });
    expect(missing.status).toBe(400);
    expect(missing.body.error).toMatch(/^workspaceRoot does not exist: /);
    const file = await post('/api/agent/threads', { kind: 'workspace', workspaceRoot: path.join(folder, 'a.txt') });
    expect(file.status).toBe(400);
    expect(file.body.error).toBe('workspaceRoot must be a directory');
  });

  it('lets a token client open any existing folder', async () => {
    const res = await post('/api/agent/threads', { kind: 'workspace', workspaceRoot: folder });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ kind: 'workspace', workspaceRoot: path.normalize(folder) });
  });

  it('refuses a browser a folder nobody picked', async () => {
    const other = await mkdtemp(path.join(os.tmpdir(), 'agent-contract-unpicked-'));
    try {
      const res = await post('/api/agent/threads', { kind: 'workspace', workspaceRoot: other }, browser);
      expect(res.status).toBe(403);
    } finally {
      await rm(other, { recursive: true, force: true });
    }
  });
});

describe('POST /workspace/pick', () => {
  it('204 when the dialog is cancelled', async () => {
    picker.next = { ok: false, reason: 'cancelled' };
    expect((await post('/api/agent/workspace/pick', {})).status).toBe(204);
  });

  it('500 with the message when the dialog fails', async () => {
    picker.next = { ok: false, reason: 'error', message: 'no display' };
    const res = await post('/api/agent/workspace/pick', {});
    expect(res.status).toBe(500);
    expect(res.body.error).toBe('no display');
  });

  it('returns the picked folder, and a browser may then open it', async () => {
    const picked = await mkdtemp(path.join(os.tmpdir(), 'agent-contract-picked-'));
    try {
      picker.next = { ok: true, path: picked };
      const res = await post('/api/agent/workspace/pick', {}, browser);
      expect(res.status).toBe(200);
      expect(res.body).toEqual({ workspaceRoot: path.normalize(picked) });
      const thread = await post('/api/agent/threads', { kind: 'workspace', workspaceRoot: picked }, browser);
      expect(thread.status).toBe(201);
    } finally {
      await rm(picked, { recursive: true, force: true });
    }
  });
});

describe('GET /threads and /threads/:id', () => {
  it('lists threads and filters by kind and folder', async () => {
    const all = await request(api.app).get('/api/agent/threads').set(api.auth);
    expect(all.status).toBe(200);
    expect(Array.isArray(all.body.threads)).toBe(true);
    const workspace = await request(api.app).get('/api/agent/threads').query({ kind: 'workspace' }).set(api.auth);
    expect(workspace.body.threads.every((t: { kind: string }) => t.kind === 'workspace')).toBe(true);
    const inFolder = await request(api.app).get('/api/agent/threads').query({ workspaceRoot: folder }).set(api.auth);
    expect(inFolder.body.threads.length).toBeGreaterThan(0);
    expect(inFolder.body.threads.every((t: { workspaceRoot: string }) => t.workspaceRoot === path.normalize(folder))).toBe(true);
  });

  it('pages with limit, hasMore, cursor, and omits collapsed-folder bodies until spaces=true', async () => {
    const created = [];
    for (let i = 0; i < 3; i += 1) {
      created.push(await post('/api/agent/threads', { title: `Page ${i}` }));
    }
    const page = await request(api.app)
      .get('/api/agent/threads')
      .query({ kind: 'home', limit: 2 })
      .set(api.auth);
    expect(page.status).toBe(200);
    expect(page.body.threads).toHaveLength(2);
    expect(page.body.hasMore).toBe(true);
    expect(typeof page.body.nextCursor).toBe('string');
    expect(page.body.spaces).toBeUndefined();

    const next = await request(api.app)
      .get('/api/agent/threads')
      .query({ kind: 'home', limit: 2, cursor: page.body.nextCursor })
      .set(api.auth);
    expect(next.status).toBe(200);
    const ids = [...page.body.threads, ...next.body.threads].map((t: { id: string }) => t.id);
    expect(new Set(ids).size).toBe(ids.length);

    const spaces = await request(api.app)
      .get('/api/agent/threads')
      .query({ kind: 'home', limit: 1, spaces: 'true' })
      .set(api.auth);
    expect(Array.isArray(spaces.body.spaces)).toBe(true);
    expect(
      spaces.body.spaces.every(
        (s: { workspaceRoot: string; threadCount: number }) =>
          typeof s.workspaceRoot === 'string' && s.threadCount >= 1,
      ),
    ).toBe(true);

    const bad = await request(api.app).get('/api/agent/threads').query({ limit: 'nope' }).set(api.auth);
    expect(bad.status).toBe(400);
    expect(bad.body.error).toBe('limit must be a positive integer');

    const titles = await request(api.app)
      .get('/api/agent/threads')
      .query({ q: 'Page 0', limit: 8 })
      .set(api.auth);
    expect(titles.body.threads.some((t: { title: string }) => t.title === 'Page 0')).toBe(true);
    void created;
  });

  it('returns a thread with running=false, 404 for an unknown id', async () => {
    const created = await post('/api/agent/threads', {});
    const res = await request(api.app).get(`/api/agent/threads/${created.body.id}`).set(api.auth);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ id: created.body.id, running: false });
    const missing = await request(api.app).get('/api/agent/threads/nope').set(api.auth);
    expect(missing.status).toBe(404);
    expect(missing.body).toEqual({ error: 'Thread not found' });
  });
});

describe('PATCH /threads/:id', () => {
  it('updates title and pinned, rejects a non-string workspaceRoot, 404 for unknown', async () => {
    const created = await post('/api/agent/threads', {});
    const res = await request(api.app)
      .patch(`/api/agent/threads/${created.body.id}`)
      .set(api.auth)
      .send({ title: 'Renamed', pinned: true });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ title: 'Renamed', pinned: true });
    const bad = await request(api.app).patch(`/api/agent/threads/${created.body.id}`).set(api.auth).send({ workspaceRoot: 5 });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toBe('workspaceRoot must be a string or null');
    const missing = await request(api.app).patch('/api/agent/threads/nope').set(api.auth).send({ title: 'x' });
    expect(missing.status).toBe(404);
  });
});

describe('GET /threads/:id/ledger', () => {
  it('is empty for a new thread, 404 for an unknown one', async () => {
    const created = await post('/api/agent/threads', {});
    const res = await request(api.app).get(`/api/agent/threads/${created.body.id}/ledger`).set(api.auth);
    expect(res.status).toBe(200);
    expect(res.body.messages).toEqual([]);
    expect(res.body.lastSeq).toBe(0);
    expect(res.body).not.toHaveProperty('activeRun');
    expect(res.body).not.toHaveProperty('lastUserSeq');
    expect((await request(api.app).get('/api/agent/threads/nope/ledger').set(api.auth)).status).toBe(404);
  });
});

describe('GET /threads/:id/artifacts/:name', () => {
  const PNG =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

  it('serves a screenshot the agent kept, as an image that does not change', async () => {
    const created = await post('/api/agent/threads', {});
    const store = await api.service.threads();
    const artifact = await store.putImage(created.body.id, PNG);
    const res = await request(api.app)
      .get(`/api/agent/threads/${created.body.id}/artifacts/${artifact?.name ?? ''}`)
      .set(api.auth);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('image/png');
    expect(res.headers['cache-control']).toContain('immutable');
  });

  it('answers 404 for a name that is not an artifact, a missing file or an unknown thread', async () => {
    const created = await post('/api/agent/threads', {});
    const base = `/api/agent/threads/${created.body.id}/artifacts/`;
    expect((await request(api.app).get(`${base}..%2Fledger.jsonl`).set(api.auth)).status).toBe(404);
    expect((await request(api.app).get(`${base}${'a'.repeat(64)}.png`).set(api.auth)).status).toBe(404);
    expect(
      (await request(api.app).get(`/api/agent/threads/nope/artifacts/${'a'.repeat(64)}.png`).set(api.auth)).status,
    ).toBe(404);
  });
});

describe('GET /threads/:id/file', () => {
  it('sends a file of the folder as a download, never as a page', async () => {
    const id = (await post('/api/agent/threads', { kind: 'workspace', workspaceRoot: folder })).body.id as string;
    writeFileSync(path.join(folder, 'Café report.html'), '<script>alert(1)</script>');
    const res = await request(api.app).get(`/api/agent/threads/${id}/file`).query({ path: 'Café report.html' }).set(api.auth);
    expect(res.status).toBe(200);
    expect(res.headers['content-disposition']).toMatch(/^attachment;.*report\.html/);
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.text).toBe('<script>alert(1)</script>');
  });

  it('answers 404 outside the folder, for a folder, and for a chat without one', async () => {
    const id = (await post('/api/agent/threads', { kind: 'workspace', workspaceRoot: folder })).body.id as string;
    const home = (await post('/api/agent/threads', {})).body.id as string;
    const status = async (thread: string, file: string) =>
      (await request(api.app).get(`/api/agent/threads/${thread}/file`).query({ path: file }).set(api.auth)).status;
    writeFileSync(path.join(folder, 'here.txt'), 'x');
    expect(await status(id, 'here.txt')).toBe(200);
    expect(await status(id, '../secret.txt')).toBe(404);
    expect(await status(id, path.resolve(folder, '..'))).toBe(404);
    expect(await status(id, '.')).toBe(404);
    expect(await status(id, 'missing.txt')).toBe(404);
    expect(await status(home, 'here.txt')).toBe(404);
  });
});

describe('changes, diff and undo', () => {
  it('reports nothing to show without runs, and validates diff and undo', async () => {
    const ws = await post('/api/agent/threads', { kind: 'workspace', workspaceRoot: folder });
    const id = ws.body.id as string;
    const changes = await request(api.app).get(`/api/agent/threads/${id}/changes`).set(api.auth);
    expect(changes.status).toBe(200);
    expect(changes.body).toEqual({ available: false, files: [], notCovered: CHECKPOINT_NOT_COVERED });

    const diff = await request(api.app).get(`/api/agent/threads/${id}/changes/diff`).set(api.auth);
    expect(diff.status).toBe(400);
    expect(diff.body.error).toBe('runIds and path are required');

    const undo = await post(`/api/agent/threads/${id}/changes/undo`, {});
    expect(undo.status).toBe(400);
    expect(undo.body.error).toBe('runIds is required');

    const home = await post('/api/agent/threads', {});
    expect((await request(api.app).get(`/api/agent/threads/${home.body.id}/changes/diff`).query({ runIds: 'r', path: 'a' }).set(api.auth)).status).toBe(404);
    expect((await post(`/api/agent/threads/${home.body.id}/changes/undo`, { runIds: ['r'] })).status).toBe(404);
  });
});

describe('GET /threads/:id/session', () => {
  it('projects a home thread: no workspace, git, PR, or diff', async () => {
    const created = await post('/api/agent/threads', {});
    const res = await request(api.app).get(`/api/agent/threads/${created.body.id}/session`).set(api.auth);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      threadId: created.body.id,
      kind: 'home',
      workspace: null,
      git: null,
      pullRequest: null,
      changes: { available: false, files: [], notCovered: CHECKPOINT_NOT_COVERED },
      diff: null,
    });
  });

  it('reports git state for a workspace repo, null git and 404 elsewhere', async () => {
    const repo = await mkdtemp(path.join(os.tmpdir(), 'agent-contract-git-'));
    try {
      await execFileAsync('git', ['-C', repo, 'init', '--quiet']);
      await writeFile(path.join(repo, 'a.txt'), 'a\n');
      await execFileAsync('git', ['-C', repo, 'add', '.']);
      await execFileAsync('git', [
        '-C', repo,
        '-c', 'user.name=contract',
        '-c', 'user.email=contract@test.local',
        'commit', '--quiet', '--no-gpg-sign', '-m', 'init',
      ]);
      const ws = await post('/api/agent/threads', { kind: 'workspace', workspaceRoot: repo });
      const res = await request(api.app).get(`/api/agent/threads/${ws.body.id}/session`).set(api.auth);
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({
        threadId: ws.body.id,
        kind: 'workspace',
        workspace: { name: path.basename(repo), root: repo },
        git: {
          branch: expect.any(String),
          head: expect.any(String),
          dirty: 0,
          remote: null,
          added: 0,
          removed: 0,
        },
        pullRequest: null,
        diff: null,
      });
      const dirtyRepo = await mkdtemp(path.join(os.tmpdir(), 'agent-contract-git-dirty-'));
      try {
        await execFileAsync('git', ['-C', dirtyRepo, 'init', '--quiet']);
        await writeFile(path.join(dirtyRepo, 'a.txt'), 'a\n');
        await execFileAsync('git', ['-C', dirtyRepo, 'add', '.']);
        await execFileAsync('git', [
          '-C', dirtyRepo,
          '-c', 'user.name=contract',
          '-c', 'user.email=contract@test.local',
          'commit', '--quiet', '--no-gpg-sign', '-m', 'init',
        ]);
        await writeFile(path.join(dirtyRepo, 'a.txt'), 'a\nb\n');
        const dirtyThread = await post('/api/agent/threads', { kind: 'workspace', workspaceRoot: dirtyRepo });
        const dirty = await request(api.app).get(`/api/agent/threads/${dirtyThread.body.id}/session`).set(api.auth);
        expect(dirty.body.git.added).toBeGreaterThan(0);
        expect(dirty.body.diff).toMatchObject({ added: expect.any(Number), removed: 0 });
        expect(dirty.body.diff.added).toBeGreaterThan(0);
      } finally {
        await rm(dirtyRepo, { recursive: true, force: true });
      }
      const plain = await post('/api/agent/threads', { kind: 'workspace', workspaceRoot: folder });
      const noRepo = await request(api.app).get(`/api/agent/threads/${plain.body.id}/session`).set(api.auth);
      expect(noRepo.body).toMatchObject({
        kind: 'workspace',
        workspace: { name: path.basename(folder), root: folder },
        git: null,
        pullRequest: null,
        diff: null,
      });
    } finally {
      await rm(repo, { recursive: true, force: true });
    }
    const missing = await request(api.app).get('/api/agent/threads/nope/session').set(api.auth);
    expect(missing.status).toBe(404);
    expect(missing.body).toEqual({ error: 'Thread not found' });
  });
});

describe('GET /workspace/files', () => {
  it('lists files for a workspace thread and refuses home or a missing overlay', async () => {
    const missing = await request(api.app).get('/api/agent/workspace/files').set(api.auth);
    expect([missing.status, missing.body]).toEqual([
      400,
      { error: 'threadId or workspaceRoot is required' },
    ]);
    const home = await post('/api/agent/threads', {});
    const homeList = await request(api.app)
      .get(`/api/agent/workspace/files?threadId=${home.body.id}`)
      .set(api.auth);
    expect([homeList.status, homeList.body]).toEqual([
      400,
      { error: 'file listing is only available on a workspace thread' },
    ]);
    const workspace = await post('/api/agent/threads', {
      kind: 'workspace',
      workspaceRoot: folder,
    });
    const listed = await request(api.app)
      .get(`/api/agent/workspace/files?threadId=${workspace.body.id}`)
      .set(api.auth);
    expect(listed.status).toBe(200);
    expect(listed.body.files.some((entry: { path: string }) => entry.path === 'a.txt')).toBe(
      true,
    );
    const byRoot = await request(api.app)
      .get(`/api/agent/workspace/files?workspaceRoot=${encodeURIComponent(folder)}`)
      .set(api.auth);
    expect(byRoot.status).toBe(200);
    expect(byRoot.body.files).toEqual(listed.body.files);
  });
});

describe('DELETE /threads/:id', () => {
  it('deletes once, then 404', async () => {
    const created = await post('/api/agent/threads', {});
    const res = await request(api.app).delete(`/api/agent/threads/${created.body.id}`).set(api.auth);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true });
    expect((await request(api.app).delete(`/api/agent/threads/${created.body.id}`).set(api.auth)).status).toBe(404);
  });
});
