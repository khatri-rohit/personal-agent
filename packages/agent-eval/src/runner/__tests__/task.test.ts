import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { gradeTrial } from '../score';
import { loadTasks, parseTask } from '../task';
import { createWorkspace } from '../workspace';

const corpus = path.join(import.meta.dirname, '../../../../../evals/tasks');
const spent = { promptTokens: 10, minutes: 1 };

let scratch = '';
beforeAll(async () => {
  scratch = await mkdtemp(path.join(os.tmpdir(), 'eval-task-'));
});
afterAll(() =>
  rm(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }),
);

async function folder(id: string, files: Record<string, string>) {
  for (const [name, text] of Object.entries(files)) {
    const file = path.join(scratch, 'tasks', id, name);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, text);
  }
  const [loaded] = await loadTasks(path.join(scratch, 'tasks'), [id]);
  return loaded!;
}

describe('the corpus', () => {
  it('every task has a solution, so `validate` proves its grading', async () => {
    const tasks = await loadTasks(corpus);
    expect(tasks.length).toBeGreaterThan(8);
    for (const { task, dir } of tasks) expect(dir, task.id).toBeDefined();
  });

  it('names a task that does not exist', async () => {
    await expect(loadTasks(corpus, ['nope'])).rejects.toThrow(/nope/);
  });
});

describe('attachments', () => {
  it('are read as the chat page would send them', async () => {
    const { uploads } = await folder('attached', {
      'task.json': JSON.stringify({
        prompt: 'p',
        answer: [{ mustMatch: 'x' }],
        attachments: [
          { file: 'a.md', name: 'Plan.docx', source: { kind: 'word' } },
        ],
      }),
      'attachments/a.md': '# Plan',
    });
    expect(uploads).toEqual([
      {
        type: 'upload',
        id: 'eval-0',
        name: 'Plan.docx',
        source: { kind: 'word' },
        text: '# Plan',
      },
    ]);
  });
});

describe('parseTask', () => {
  it('needs only a prompt and something that grades it', () => {
    const task = parseTask('x', { prompt: 'p' }, { hasTests: true });
    expect(task).toMatchObject({ posture: 'agent', scope: { allow: [] } });
    expect(task.checks[0]?.run).toMatch(/node --test/);
  });

  it('says which field of which task is wrong', () => {
    expect(() => parseTask('x', { prompt: 'p' })).toThrow(/x: nothing grades/);
    expect(() => parseTask('x', { answer: [{ mustMatch: 'a' }] })).toThrow(
      /x: prompt/,
    );
    expect(() => parseTask('x', { prompt: 'p', posture: 'yolo' })).toThrow(
      /x: posture/,
    );
  });
});

describe('gradeTrial', () => {
  it('runs hidden tests the agent never had, and does not count them as its changes', async () => {
    const loaded = await folder('hidden', {
      'task.json': JSON.stringify({ prompt: 'p', scope: { allow: ['a.txt'] } }),
      'workspace/a.txt': 'before',
      'tests/a.test.mjs': `import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
test('a', () => assert.equal(readFileSync('a.txt', 'utf8'), 'after'));
`,
    });
    const workspace = (await createWorkspace(
      loaded,
      path.join(scratch, 'work'),
    ))!;
    expect((await gradeTrial({ loaded, workspace, ...spent })).failure).toBe(
      'checks-failed',
    );
    await createWorkspace(loaded, workspace);
    await writeFile(path.join(workspace, 'a.txt'), 'after');
    const grade = await gradeTrial({ loaded, workspace, ...spent });
    expect(grade).toMatchObject({ passed: true, changed: ['a.txt'] });
  }, 30_000);

  it('grades a Home chat by its answer', async () => {
    const loaded = {
      task: parseTask('q', { prompt: 'p', answer: [{ mustMatch: 'yes' }] }),
      uploads: [],
      taskHash: 'h',
    };
    const grade = (answer?: string) =>
      gradeTrial({
        loaded,
        workspace: null,
        ...(answer ? { answer } : {}),
        ...spent,
      });
    expect((await grade('Yes.')).passed).toBe(true);
    expect((await grade('No.')).failure).toBe('wrong-answer');
    expect((await grade()).failure).toBe('wrong-answer');
  });
});
