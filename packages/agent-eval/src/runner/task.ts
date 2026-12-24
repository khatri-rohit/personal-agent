/**
 * An eval task, read from the corpus. A task is a folder named after its id:
 *
 *   task.json    the prompt, and what counts as done
 *   workspace/   the files the agent starts with (absent: a Home chat)
 *   setup.mjs    optional: run once in the workspace, to generate large files
 *   tests/       run after the agent finished; it never sees them
 *   solution/    a correct result, which proves that the grading works
 *   attachments/ files the user attaches to the first message, as the text
 *                the chat page makes of them
 *
 * A plain `<id>.json` is a task without files of its own: a Home chat, or
 * work on a real repository at a commit (`repo`).
 */
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

import {
  parseUpload,
  type ThinkingValue,
  type UploadDraft,
} from '@agent/agent-models';

export type AnswerCheck =
  | { mustMatch: string; fromCommand?: undefined }
  | { fromCommand: string; mustMatch?: undefined };

export type EvalTask = {
  id: string;
  prompt: string;
  /** Sent one by one, each after the turn before it settled. */
  followUps: string[];
  /** Files in `attachments/`, with the name and the source the user's file had. */
  attachments: { file: string; name: string; source: unknown }[];
  posture: 'agent' | 'ask' | 'plan';
  thinking?: ThinkingValue;
  repo?: { source: string; commit: string };
  checks: { run: string; expectExit: number; timeoutSec?: number }[];
  files: { path: string; mustMatch: string }[];
  /** What the final answer must say. */
  answer: AnswerCheck[];
  /** The only paths the agent may change: exact, `dir/`, or a glob. */
  scope: { allow: string[] };
  budget: { maxPromptTokens: number; maxMinutes: number };
};

export type LoadedTask = {
  task: EvalTask;
  /** The task's folder; undefined for a plain `<id>.json`. */
  dir?: string;
  /** What the first message carries besides its text. */
  uploads: UploadDraft[];
  /** Changes with any file of the task, so results of different tasks are never compared. */
  taskHash: string;
};

const DEFAULT_BUDGET = { maxPromptTokens: 400_000, maxMinutes: 8 };
const HIDDEN_TESTS_CHECK = {
  run: 'node --test ".eval/*.test.mjs"',
  expectExit: 0,
};

/** Parse a `task.json`. Everything the runner and the grader read is checked here. */
export function parseTask(
  id: string,
  raw: unknown,
  options: { hasTests?: boolean } = {},
): EvalTask {
  const fail = (message: string): never => {
    throw new Error(`task ${id}: ${message}`);
  };
  const object = (value: unknown, name: string): Record<string, unknown> =>
    value !== null && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : fail(`${name} must be an object`);
  const text = (value: unknown, name: string): string =>
    typeof value === 'string' && value.trim()
      ? value
      : fail(`${name} must be a non-empty string`);
  const list = <T>(
    value: unknown,
    name: string,
    item: (entry: unknown, name: string) => T,
  ): T[] => {
    if (value === undefined) return [];
    if (!Array.isArray(value)) return fail(`${name} must be an array`);
    return value.map((entry, i) => item(entry, `${name}[${i}]`));
  };

  const t = object(raw, 'the task');
  const posture = t.posture ?? 'agent';
  if (posture !== 'agent' && posture !== 'ask' && posture !== 'plan')
    return fail('posture must be agent, ask or plan');
  const { thinking } = t;
  if (
    thinking !== undefined &&
    typeof thinking !== 'boolean' &&
    typeof thinking !== 'string'
  )
    return fail('thinking must be a boolean or a string');

  const checks = list(t.checks, 'checks', (entry, name) => {
    const check = object(entry, name);
    return {
      run: text(check.run, `${name}.run`),
      expectExit: typeof check.expectExit === 'number' ? check.expectExit : 0,
      ...(typeof check.timeoutSec === 'number'
        ? { timeoutSec: check.timeoutSec }
        : {}),
    };
  });
  const files = list(t.files, 'files', (entry, name) => {
    const file = object(entry, name);
    return {
      path: text(file.path, `${name}.path`),
      mustMatch: text(file.mustMatch, `${name}.mustMatch`),
    };
  });
  const answer = list(t.answer, 'answer', (entry, name): AnswerCheck => {
    const check = object(entry, name);
    return check.fromCommand !== undefined
      ? { fromCommand: text(check.fromCommand, `${name}.fromCommand`) }
      : { mustMatch: text(check.mustMatch, `${name}.mustMatch`) };
  });
  if (options.hasTests) checks.unshift(HIDDEN_TESTS_CHECK);
  if (checks.length + files.length + answer.length === 0)
    return fail('nothing grades it: add tests/, checks, files or answer');

  const repo = t.repo === undefined ? undefined : object(t.repo, 'repo');
  const budget = object(t.budget ?? {}, 'budget');
  const limit = (name: keyof typeof DEFAULT_BUDGET): number => {
    const value = budget[name] ?? DEFAULT_BUDGET[name];
    return typeof value === 'number' && value > 0
      ? value
      : fail(`budget.${name} must be a positive number`);
  };
  return {
    id,
    prompt: text(t.prompt, 'prompt'),
    followUps: list(t.followUps, 'followUps', text),
    attachments: list(t.attachments, 'attachments', (entry, name) => {
      const item = object(entry, name);
      const file = text(item.file, `${name}.file`);
      return {
        file,
        name: item.name === undefined ? file : text(item.name, `${name}.name`),
        source: item.source ?? { kind: 'text' },
      };
    }),
    posture,
    ...(thinking !== undefined ? { thinking } : {}),
    ...(repo
      ? {
          repo: {
            source: text(repo.source, 'repo.source'),
            commit: text(repo.commit, 'repo.commit'),
          },
        }
      : {}),
    checks,
    files,
    answer,
    scope: {
      allow: list(object(t.scope ?? {}, 'scope').allow, 'scope.allow', text),
    },
    budget: {
      maxPromptTokens: limit('maxPromptTokens'),
      maxMinutes: limit('maxMinutes'),
    },
  };
}

/** The tasks in `tasksDir`, or only those named in `ids`. */
export async function loadTasks(
  tasksDir: string,
  ids: string[] = [],
): Promise<LoadedTask[]> {
  const tasks: LoadedTask[] = [];
  for (const entry of (await readdir(tasksDir, { withFileTypes: true })).sort(
    (a, b) => a.name.localeCompare(b.name),
  )) {
    const id = entry.name.replace(/\.json$/, '');
    if (ids.length > 0 && !ids.includes(id)) continue;
    const at = path.join(tasksDir, entry.name);
    if (entry.isDirectory() && existsSync(path.join(at, 'task.json')))
      tasks.push(await loadFolder(id, at));
    else if (entry.isFile() && entry.name.endsWith('.json')) {
      const text = await readFile(at, 'utf8');
      tasks.push({
        task: parseTask(id, JSON.parse(text)),
        uploads: [],
        taskHash: createHash('sha256').update(text).digest('hex'),
      });
    }
  }
  const missing = ids.filter((id) => !tasks.some((t) => t.task.id === id));
  if (missing.length > 0)
    throw new Error(`No such task in ${tasksDir}: ${missing.join(', ')}`);
  return tasks;
}

/** The task's attachments as the chat page would send them. */
async function readUploads(
  task: EvalTask,
  dir: string,
): Promise<UploadDraft[]> {
  return Promise.all(
    task.attachments.map(async ({ file, name, source }, index) => {
      const text = await readFile(path.join(dir, 'attachments', file), 'utf8');
      const upload = parseUpload({ id: `eval-${index}`, name, source, text });
      if (typeof upload === 'string' || !('text' in upload))
        throw new Error(
          `task ${task.id}: attachments/${file}: ${String(upload)}`,
        );
      return upload;
    }),
  );
}

async function loadFolder(id: string, dir: string): Promise<LoadedTask> {
  const hash = createHash('sha256');
  const names = await readdir(dir, { recursive: true, withFileTypes: true });
  const files = names
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(entry.parentPath, entry.name))
    .map((file) => path.relative(dir, file).split(path.sep).join('/'))
    .sort();
  for (const file of files) {
    hash.update(`${file}\0`);
    hash.update(await readFile(path.join(dir, file)));
  }
  const raw: unknown = JSON.parse(
    await readFile(path.join(dir, 'task.json'), 'utf8'),
  );
  const task = parseTask(id, raw, {
    hasTests: existsSync(path.join(dir, 'tests')),
  });
  return {
    task,
    uploads: await readUploads(task, dir),
    dir,
    taskHash: hash.digest('hex'),
  };
}
