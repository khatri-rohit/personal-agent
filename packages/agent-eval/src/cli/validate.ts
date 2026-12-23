/** `validate`: prove every task's grading in both directions, without a model. */
import { existsSync } from 'node:fs';
import { cp, mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { gradeTrial, type Grade } from '../runner/score';
import { loadTasks, type LoadedTask } from '../runner/task';
import { createWorkspace } from '../runner/workspace';
import type { Args } from './args';
import { table } from './format';
import { taskIds, tasksDir } from './trials';

export const VALIDATE_HELP = `validate [--task <id>[,<id>]] [--tasks-dir evals/tasks]
  Check that each task fails before the work is done and passes with its solution. No model, no cost.`;

/** Files of a solution are laid over the workspace; `answer.md` is what the agent should say. */
async function gradeWith(
  loaded: LoadedTask,
  dir: string,
  solution: string | null,
): Promise<Grade> {
  const workspace = await createWorkspace(loaded, dir);
  const answerFile = solution ? path.join(solution, 'answer.md') : '';
  if (solution && workspace)
    await cp(solution, workspace, {
      recursive: true,
      filter: (file) => file !== answerFile,
    });
  return gradeTrial({
    loaded,
    workspace,
    ...(answerFile && existsSync(answerFile)
      ? { answer: await readFile(answerFile, 'utf8') }
      : {}),
    promptTokens: 0,
    minutes: 0,
  });
}

function reasons(grade: Grade): string {
  return [
    ...grade.checks
      .filter((c) => !c.passed)
      .map((c) => `${c.run}: ${c.outTail.trim().slice(-200)}`),
    ...grade.files
      .filter((f) => !f.passed)
      .map((f) => `${f.path}: ${f.reason}`),
    ...grade.answers
      .filter((a) => !a.passed)
      .map((a) => `answer: /${a.mustMatch}/`),
    ...grade.scopeViolations.map((file) => `out of scope: ${file}`),
  ].join('; ');
}

async function validateTask(
  loaded: LoadedTask,
  root: string,
): Promise<string[]> {
  const { id } = loaded.task;
  const solution = loaded.dir ? path.join(loaded.dir, 'solution') : '';
  if (!solution || !existsSync(solution)) return [id, 'no solution', ''];
  const dir = path.join(root, id);
  if ((await gradeWith(loaded, dir, null)).passed)
    return [id, 'FAIL', 'passes with no work done'];
  const solved = await gradeWith(loaded, dir, solution);
  return solved.passed ? [id, 'ok', ''] : [id, 'FAIL', reasons(solved)];
}

export async function validateCommand(args: Args): Promise<number> {
  const tasks = await loadTasks(tasksDir(args), taskIds(args));
  const root = await mkdtemp(path.join(os.tmpdir(), 'eval-validate-'));
  try {
    const rows = await Promise.all(
      tasks.map((loaded) => validateTask(loaded, root)),
    );
    console.log(table(['task', 'grading', 'why'], rows));
    return rows.some(([, verdict]) => verdict === 'FAIL') ? 1 : 0;
  } finally {
    await rm(root, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 200,
    });
  }
}
