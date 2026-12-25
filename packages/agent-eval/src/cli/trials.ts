/** `run`: start the agent, run the tasks, grade them, stop it. */
import { mkdir } from 'node:fs/promises';
import path from 'node:path';

import { runSuite, type SuiteRun } from '../runner/runner';
import { startServer } from '../runner/server';
import { loadTasks } from '../runner/task';
import { evalHome, flag, intFlag, type Args } from './args';

/** The model the baseline was recorded on: cheap enough to repeat every task, so evals are run often. */
const EVAL_MODEL = 'deepseek-v4.1-flash:1214';

/** Trials at once: more would only queue at the model provider and blur the minutes. */
const MAX_PARALLEL = 4;

export const RUN_HELP = `run [--task <id>[,<id>]] [--repeat 1] [--parallel 2] [--model ${EVAL_MODEL}]
    [--thinking <value>] [--continues 2] [--max-weekly-percent 10] [--label <name>]
  Build this checkout, start it on an empty eval home, run the tasks and grade each result. Uses your
  Ollama key (OLLAMA_API_KEY in the environment or .env) and spends tokens.
  --parallel: trials at once (max ${MAX_PARALLEL}). --max-weekly-percent: stop after this share of the week's allowance.`;

/** Options every command that runs or reads tasks takes. */
export function tasksDir(args: Args): string {
  return path.resolve(flag(args, 'tasks-dir') ?? 'evals/tasks');
}

export function taskIds(args: Args): string[] {
  return flag(args, 'task')?.split(',').filter(Boolean) ?? [];
}

export async function runTasks(args: Args): Promise<SuiteRun> {
  const tasks = await loadTasks(tasksDir(args), taskIds(args));
  const repeat = intFlag(args, 'repeat', 1);
  const model = flag(args, 'model') ?? EVAL_MODEL;
  const thinking = flag(args, 'thinking');
  const home = evalHome(args);
  await mkdir(home, { recursive: true });

  console.log(
    `${tasks.length} task(s) × ${repeat} on ${model}. Building and starting the agent …`,
  );
  const server = await startServer({ repo: process.cwd(), home });
  try {
    if (!(await server.api.connected()))
      throw new Error(
        'No Ollama key. Set OLLAMA_API_KEY in the environment or in .env.',
      );
    const run = await runSuite(server.api, {
      tasks,
      repeat,
      evalHome: home,
      parallel: Math.min(MAX_PARALLEL, intFlag(args, 'parallel', 2)),
      model,
      ...(thinking !== undefined
        ? {
            thinking:
              thinking === 'true'
                ? true
                : thinking === 'false'
                  ? false
                  : thinking,
          }
        : {}),
      continues: intFlag(args, 'continues', 2),
      maxWeeklyPercent: intFlag(args, 'max-weekly-percent', 10),
      label: flag(args, 'label') ?? 'run',
      log: (message) => console.log(message),
    });
    const passed = run.results.filter(
      (result) => result.status === 'passed',
    ).length;
    console.log(
      `\n${passed} of ${run.results.length} passed. Results: ${path.relative(process.cwd(), run.resultsDir)}`,
    );
    return run;
  } finally {
    await server.stop();
  }
}

export async function runCommand(args: Args): Promise<number> {
  const { results } = await runTasks(args);
  return results.every((result) => result.status === 'passed') ? 0 : 1;
}
