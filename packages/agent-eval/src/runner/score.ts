/** Grade a trial from checks, files, and run outcome. */
import { existsSync } from 'node:fs';
import { cp, readFile } from 'node:fs/promises';
import path from 'node:path';

import { exec, git } from './exec';
import type { EvalTask, LoadedTask } from './task';

type CheckResult = {
  run: string;
  exit: number;
  passed: boolean;
  timedOut: boolean;
  outTail: string;
};
type FileResult = { path: string; passed: boolean; reason?: string };
type AnswerResult = {
  mustMatch: string;
  passed: boolean;
  fromCommand?: string;
  expected?: string;
};

export type FailureCategory =
  | 'checks-failed'
  | 'files-wrong'
  | 'wrong-answer'
  | 'out-of-scope'
  | 'limit'
  | 'over-budget'
  | 'infra';

export type Grade = {
  checks: CheckResult[];
  checksPassed: boolean;
  files: FileResult[];
  filesPassed: boolean;
  answers: AnswerResult[];
  answersPassed: boolean;
  changed: string[];
  scopeViolations: string[];
  budget: {
    promptTokens: number;
    minutes: number;
    unresolvedLimit?: string;
    ok: boolean;
  };
  correct: boolean;
  passed: boolean;
  failure?: FailureCategory;
};

/** The first reason in reading order: what was wrong with the work, then how it ended, then spend. */
function failureOf(grade: Omit<Grade, 'failure'>): FailureCategory | undefined {
  if (!grade.checksPassed) return 'checks-failed';
  if (!grade.filesPassed) return 'files-wrong';
  if (!grade.answersPassed) return 'wrong-answer';
  if (grade.scopeViolations.length > 0) return 'out-of-scope';
  if (grade.budget.unresolvedLimit) return 'limit';
  if (!grade.budget.ok) return 'over-budget';
  return undefined;
}

function literal(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Grade an answer against a task's answer checks. `run` executes a
 * `fromCommand` where the trial ran and returns its trimmed output.
 */
export async function gradeAnswer(
  checks: EvalTask['answer'],
  answer: string,
  run: (command: string) => Promise<string>,
): Promise<AnswerResult[]> {
  const results: AnswerResult[] = [];
  for (const check of checks) {
    if (check.fromCommand !== undefined) {
      const expected = (await run(check.fromCommand)).trim();
      results.push({
        mustMatch: literal(expected),
        fromCommand: check.fromCommand,
        expected,
        passed:
          expected.length > 0 &&
          new RegExp(literal(expected), 'i').test(answer),
      });
    } else {
      results.push({
        mustMatch: check.mustMatch,
        passed: new RegExp(check.mustMatch, 'im').test(answer),
      });
    }
  }
  return results;
}

/** Trimmed stdout of a short command. */
export async function commandOutput(
  command: string,
  cwd: string,
): Promise<string> {
  const result = await exec(command, [], {
    cwd,
    shell: true,
    timeoutMs: 60_000,
  });
  return result.code === 0 ? result.out.trim() : '';
}

const DEFAULT_CHECK_TIMEOUT_SEC = 300;

/** `scope.allow` entries: exact paths, `dir/` prefixes, or globs with `*` (one segment) and `**`. */
function scopeMatcher(allow: string[]): (file: string) => boolean {
  const patterns = allow.map((entry) => {
    const pattern = entry.replace(/\\/g, '/');
    if (pattern.endsWith('/'))
      return (file: string) => file.startsWith(pattern);
    if (!pattern.includes('*')) return (file: string) => file === pattern;
    const source = pattern
      .split('**')
      .map((part) =>
        part
          .split('*')
          .map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&'))
          .join('[^/]*'),
      )
      .join('.*');
    const regex = new RegExp(`^${source}$`);
    return (file: string) => regex.test(file);
  });
  return (file) => patterns.some((match) => match(file));
}

async function changedFiles(dir: string): Promise<string[]> {
  const tracked = await git(dir, ['diff', '--name-only', 'HEAD']);
  const untracked = await git(dir, [
    'ls-files',
    '--others',
    '--exclude-standard',
  ]);
  return [
    ...new Set(
      `${tracked.stdout}\n${untracked.stdout}`
        .split('\n')
        .map((line) => line.trim().replace(/\\/g, '/'))
        .filter(Boolean),
    ),
  ].sort();
}

/**
 * Grade a trial from its end state: what changed, the checks (the task's
 * hidden tests first, copied in only now), file assertions, what the final
 * answer says, scope and budget. How the agent got there is not graded.
 * A Home chat has no workspace: only its answer and budget count.
 */
export async function gradeTrial(input: {
  loaded: LoadedTask;
  workspace: string | null;
  answer?: string;
  promptTokens: number;
  minutes: number;
  unresolvedLimit?: string;
}): Promise<Grade> {
  const { task, dir: taskDir } = input.loaded;
  const dir = input.workspace ?? '';
  const inWorkdir = input.workspace !== null;
  const changed = inWorkdir ? await changedFiles(dir) : [];
  const tests = taskDir ? path.join(taskDir, 'tests') : '';
  if (inWorkdir && tests && existsSync(tests))
    await cp(tests, path.join(dir, '.eval'), { recursive: true });
  const checks: CheckResult[] = [];
  for (const check of inWorkdir ? task.checks : []) {
    const result = await exec(check.run, [], {
      cwd: dir,
      shell: true,
      timeoutMs: (check.timeoutSec ?? DEFAULT_CHECK_TIMEOUT_SEC) * 1000,
    });
    checks.push({
      run: check.run,
      exit: result.code,
      passed: !result.timedOut && result.code === check.expectExit,
      timedOut: result.timedOut,
      outTail: result.out.slice(-1500),
    });
  }

  const files: FileResult[] = [];
  for (const entry of inWorkdir ? task.files : []) {
    try {
      const text = await readFile(path.join(dir, entry.path), 'utf8');
      const passed = new RegExp(entry.mustMatch, 'm').test(text);
      files.push({
        path: entry.path,
        passed,
        ...(passed ? {} : { reason: `no match for /${entry.mustMatch}/` }),
      });
    } catch {
      files.push({ path: entry.path, passed: false, reason: 'file missing' });
    }
  }

  const answers = await gradeAnswer(
    task.answer,
    input.answer ?? '',
    (command) => commandOutput(command, inWorkdir ? dir : process.cwd()),
  );

  const allowed = scopeMatcher(task.scope.allow);
  const scopeViolations = changed.filter((file) => !allowed(file));

  const budgetOk =
    input.promptTokens <= task.budget.maxPromptTokens &&
    input.minutes <= task.budget.maxMinutes &&
    !input.unresolvedLimit;

  const checksPassed = checks.every((check) => check.passed);
  const filesPassed = files.every((file) => file.passed);
  const answersPassed = answers.every((answer) => answer.passed);
  const correct =
    checksPassed &&
    filesPassed &&
    answersPassed &&
    scopeViolations.length === 0 &&
    !input.unresolvedLimit;
  const grade: Omit<Grade, 'failure'> = {
    checks,
    checksPassed,
    files,
    filesPassed,
    answers,
    answersPassed,
    changed,
    scopeViolations,
    budget: {
      promptTokens: input.promptTokens,
      minutes: input.minutes,
      ...(input.unresolvedLimit
        ? { unresolvedLimit: input.unresolvedLimit }
        : {}),
      ok: budgetOk,
    },
    correct,
    passed: correct,
  };
  const failure = failureOf(grade);
  return { ...grade, ...(failure ? { failure } : {}) };
}
