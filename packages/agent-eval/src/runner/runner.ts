/** Eval trial runner: API runs, grading, parallel suites. */
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

import {
  errorText,
  isPauseStop,
  isResumableStop,
  limitMessage,
  RUN_CANCELLED_REASON,
  RUN_PAUSED_PREFIX,
  type ThinkingValue,
  type ThreadLastRun,
} from '@agent/agent-models';

import { readLedger } from '../read/ledger';
import { listRuns } from '../read/runs';
import { linesOf, readRunTrace } from '../read/trace';
import { flattenRuns, loadRunMetrics } from '../metrics/load';
import type { RunMetrics } from '../metrics/run-metrics';
import type { ApiClient } from './api-client';
import { trialCost, type TrialCost } from './cost';
import { gradeTrial, type FailureCategory, type Grade } from './score';
import type { LoadedTask } from './task';
import { createWorkspace } from './workspace';

const CONTINUE_MESSAGE = 'Continue from where the last run stopped.';
const CANCEL_SETTLE_MS = 120_000;
const OVER_BUDGET_FACTOR = 2;
const BUDGET_CHECK_MS = 30_000;
const CAPACITY_SKIP = 'capacity';

type TrialStatus = 'passed' | 'failed' | 'skipped' | 'error';

type TrialEnd =
  'settled' | 'timeout' | 'over-budget' | 'cancelled' | 'capacity' | 'error';

export type TrialClient = Pick<
  ApiClient,
  'createThread' | 'startRun' | 'cancelRun' | 'settledLastRun'
>;

type TrialOptions = Pick<
  RunnerOptions,
  'evalHome' | 'model' | 'thinking' | 'continues'
>;

export type TrialResult = {
  taskId: string;
  trial: number;
  harnessSha: string;
  harnessDirty: string | null;
  taskHash: string;
  model: string;
  thinking?: ThinkingValue;
  system1Setup?: string;
  harnessFlags?: Record<string, boolean>;
  status: TrialStatus;
  ended?: TrialEnd;
  reason?: string;
  checksPassed?: boolean;
  filesPassed?: boolean;
  answersPassed?: boolean;
  scopeViolations?: string[];
  budgetOk?: boolean;
  failure?: FailureCategory;
  continues: number;
  limitReason?: string;
  promptTokens?: number;
  cost?: TrialCost;
  minutes?: number;
  grade?: Grade;
  metrics?: RunMetrics[];
  threadId?: string;
  runIds: string[];
  startedAt: string;
  finishedAt: string;
};

type RunnerOptions = {
  tasks: LoadedTask[];
  repeat: number;
  evalHome: string;
  model: string;
  thinking?: ThinkingValue;
  continues: number;
  parallel?: number;
  maxWeeklyPercent: number;
  label: string;
  log: (message: string) => void;
};

export type SuiteRun = { resultsDir: string; results: TrialResult[] };

/** `summary.json` in a suite run's results folder; the trial files are the only copy of the results. */
export const SUITE_META_FILE = 'summary.json';

export type SuiteRunMeta = {
  label: string;
  harnessSha: string;
  harnessDirty: string | null;
  model: string;
  thinking?: ThinkingValue;
  tasks: string[];
  repeat: number;
  startBalance: { session: number | null; weekly: number | null };
  startedAt: string;
  finishedAt?: string;
  stopped?: string;
};

type Balance = { session: number | null; weekly: number | null };

function balanceOf(raw: unknown): Balance {
  const legacy = (
    raw as {
      legacy?: {
        session?: { remainingPercent?: number };
        weekly?: { remainingPercent?: number };
      };
    } | null
  )?.legacy;
  return {
    session: legacy?.session?.remainingPercent ?? null,
    weekly: legacy?.weekly?.remainingPercent ?? null,
  };
}

/**
 * `<mode>/thinking=<value>`, e.g. `enforce/thinking=auto`. The mode is what
 * the traces show (`off` without System 1 lines, `mixed` when runs disagree),
 * not what the API was asked for.
 */
function system1SetupOf(
  metrics: RunMetrics[],
  thinking: ThinkingValue | undefined,
): string {
  const modes = new Set(metrics.map((m) => m.system1?.mode ?? 'off'));
  const mode =
    modes.size === 0 ? 'off' : modes.size === 1 ? [...modes][0]! : 'mixed';
  return `${mode}/thinking=${thinking === undefined ? 'default' : String(thinking)}`;
}

async function trialFlags(
  runs: Array<{ runId: string; tracePath: string }>,
): Promise<Record<string, boolean> | undefined> {
  let found: Record<string, boolean> | undefined;
  for (const run of runs) {
    const { lines } = await readRunTrace(run.tracePath);
    const start = linesOf(lines, 'run_start')[0];
    const flags = start?.flags as Record<string, boolean> | undefined;
    if (!flags) continue;
    if (found && flagSetKey(found) !== flagSetKey(flags)) {
      throw new Error(
        `run ${run.runId} used other harness flags than the trial's first run`,
      );
    }
    found ??= flags;
  }
  return found;
}

/** A flag set as one comparable string (names sorted). */
export function flagSetKey(flags: Record<string, boolean>): string {
  return Object.keys(flags)
    .sort()
    .map((name) => `${name}:${flags[name] ? 'on' : 'off'}`)
    .join(',');
}

async function trialPromptTokens(
  home: string,
  threadId: string,
): Promise<number> {
  let total = 0;
  for (const run of flattenRuns(await listRuns(home, { threadId }))) {
    const { lines } = await readRunTrace(run.tracePath);
    for (const line of linesOf(lines, 'llm_response'))
      total += line.usage?.promptTokens ?? 0;
  }
  return total;
}

/**
 * One trial: a fresh workspace, a thread, the task prompt plus up to
 * `continues` Continue messages on resumable stops, then a grade of the
 * settled workspace. Never throws: failures are an `error` trial.
 */
export async function runTrial(
  api: TrialClient,
  opts: TrialOptions,
  loaded: LoadedTask,
  trial: number,
  base: Omit<
    TrialResult,
    | 'taskId'
    | 'trial'
    | 'taskHash'
    | 'status'
    | 'continues'
    | 'runIds'
    | 'startedAt'
    | 'finishedAt'
  >,
): Promise<TrialResult> {
  const { task } = loaded;
  const startedAt = new Date();
  const thinking = opts.thinking ?? task.thinking;
  const result: TrialResult = {
    ...base,
    taskId: task.id,
    trial,
    taskHash: loaded.taskHash,
    ...(thinking !== undefined ? { thinking } : {}),
    status: 'error',
    continues: 0,
    runIds: [],
    startedAt: startedAt.toISOString(),
    finishedAt: '',
  };
  try {
    const workspace = await createWorkspace(
      loaded,
      path.join(opts.evalHome, 'workdirs', `${task.id}-${trial}`),
    );

    const thread = await api.createThread({
      ...(workspace ? { workspaceRoot: workspace } : {}),
      model: opts.model,
      title: `eval ${task.id} #${trial}`,
    });
    result.threadId = thread.id;
    const workStartedAt = Date.now();

    const deadline =
      workStartedAt + task.budget.maxMinutes * 2 * 60_000 + 10 * 60_000;
    const turns = [task.prompt, ...task.followUps];
    let limitReason: string | undefined;
    for (const [turnIndex, turnPrompt] of turns.entries()) {
      if (turnIndex > 0 && (result.ended !== 'settled' || limitReason)) break;
      let message = turnPrompt;
      for (;;) {
        let started: { runId: string };
        try {
          started = await api.startRun({
            threadId: thread.id,
            content: message,
            ...(message === task.prompt ? { attachments: loaded.uploads } : {}),
            model: opts.model,
            posture: task.posture,
            ...(thinking !== undefined ? { thinking } : {}),
          });
        } catch (error) {
          const text = errorText(error);
          if (!text.startsWith(RUN_PAUSED_PREFIX)) throw error;
          limitReason = limitMessage(
            'limit.capacity',
            text.slice(RUN_PAUSED_PREFIX.length).trim(),
          );
          break;
        }
        const { runId } = started;
        result.runIds.push(runId);
        const budgetStop = task.budget.maxPromptTokens * OVER_BUDGET_FACTOR;
        let lastRun: ThreadLastRun | null = null;
        let stopped: { ended: TrialEnd; reason: string } | undefined;
        while (!lastRun && !stopped) {
          lastRun = await api.settledLastRun(
            thread.id,
            runId,
            Math.max(0, Math.min(BUDGET_CHECK_MS, deadline - Date.now())),
          );
          if (lastRun) break;
          if (Date.now() >= deadline) {
            stopped = {
              ended: 'timeout',
              reason: 'eval.timeout: trial passed its hard deadline',
            };
          } else if (
            (await trialPromptTokens(opts.evalHome, thread.id)) > budgetStop
          ) {
            stopped = {
              ended: 'over-budget',
              reason: `eval.budget: trial passed ${budgetStop} prompt tokens`,
            };
          }
        }
        if (!lastRun) {
          await api.cancelRun(runId);
          if (!(await api.settledLastRun(thread.id, runId, CANCEL_SETTLE_MS))) {
            throw new Error(
              `run ${runId} did not settle within ${CANCEL_SETTLE_MS / 1000}s of its cancel; workspace not graded`,
            );
          }
          result.ended = stopped!.ended;
          limitReason = stopped!.reason;
          break;
        }
        limitReason = lastRun.limitReason;
        result.ended =
          limitReason === RUN_CANCELLED_REASON
            ? 'cancelled'
            : lastRun.status === 'error'
              ? 'error'
              : 'settled';
        if (
          !limitReason ||
          !isResumableStop(limitReason) ||
          isPauseStop(limitReason)
        )
          break;
        if (result.continues >= opts.continues) break;
        result.continues += 1;
        message = CONTINUE_MESSAGE;
      }
    }
    if (limitReason) result.limitReason = limitReason;

    const runs = flattenRuns(
      await listRuns(opts.evalHome, { threadId: thread.id }),
    ).filter((run) => result.runIds.includes(run.runId));
    const metrics = await loadRunMetrics(opts.evalHome, runs);
    result.metrics = metrics;
    result.system1Setup = system1SetupOf(metrics, thinking);
    const harnessFlags = await trialFlags(runs);
    if (harnessFlags) result.harnessFlags = harnessFlags;

    if (limitReason && isPauseStop(limitReason)) {
      result.ended = 'capacity';
      result.status = 'skipped';
      result.reason = `${CAPACITY_SKIP}: ${limitReason}`;
      result.finishedAt = new Date().toISOString();
      return result;
    }
    const promptTokens = metrics.reduce(
      (sum, m) => sum + m.promptTokens.total,
      0,
    );
    const minutes = (Date.now() - workStartedAt) / 60_000;
    result.promptTokens = promptTokens;
    result.cost = await trialCost(flattenRuns(runs));
    result.minutes = Math.round(minutes * 10) / 10;

    const lastRunId = result.runIds.at(-1);
    const answer = (await readLedger(opts.evalHome, thread.id)).envelopes
      .filter(
        (envelope) =>
          envelope.runId === lastRunId && envelope.record.role === 'assistant',
      )
      .map((envelope) =>
        typeof envelope.record.content === 'string'
          ? envelope.record.content
          : '',
      )
      .filter(Boolean)
      .join('\n\n');
    const grade = await gradeTrial({
      loaded,
      workspace,
      ...(answer ? { answer } : {}),
      promptTokens,
      minutes,
      ...(limitReason ? { unresolvedLimit: limitReason } : {}),
    });
    result.grade = grade;
    result.checksPassed = grade.checksPassed;
    result.filesPassed = grade.filesPassed;
    result.answersPassed = grade.answersPassed;
    result.scopeViolations = grade.scopeViolations;
    result.budgetOk = grade.budget.ok;
    if (grade.failure) result.failure = grade.failure;
    result.status = grade.passed ? 'passed' : 'failed';
  } catch (error) {
    result.status = 'error';
    result.ended = 'error';
    result.failure = 'infra';
    result.reason = errorText(error);
  }
  result.finishedAt = new Date().toISOString();
  return result;
}

/**
 * Run each task `repeat` times through the real API, grade each trial from
 * its end state, and write one JSON file per trial plus `summary.json` under
 * `<evalHome>/results/<time>-<label>/`.
 */
export async function runSuite(
  api: ApiClient,
  opts: RunnerOptions,
): Promise<SuiteRun> {
  const version = (await api.version())?.harnessVersion;
  if (!version) throw new Error('The agent was built outside a git checkout.');
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const resultsDir = path.join(
    opts.evalHome,
    'results',
    `${stamp}-${opts.label}`,
  );
  await mkdir(resultsDir, { recursive: true });

  const start = balanceOf(await api.balance());
  const results: TrialResult[] = [];
  const base = {
    harnessSha: version.sha,
    harnessDirty: version.dirty,
    model: opts.model,
  };
  const meta: SuiteRunMeta = {
    label: opts.label,
    ...base,
    ...(opts.thinking !== undefined ? { thinking: opts.thinking } : {}),
    tasks: opts.tasks.map((loaded) => loaded.task.id),
    repeat: opts.repeat,
    startBalance: start,
    startedAt: new Date().toISOString(),
  };
  const writeMeta = () =>
    writeFile(
      path.join(resultsDir, SUITE_META_FILE),
      `${JSON.stringify(meta, null, 2)}\n`,
    );
  await writeMeta();
  let stopped: string | undefined;

  const jobs = opts.tasks.flatMap((loaded) =>
    Array.from({ length: opts.repeat }, (_, index) => ({
      loaded,
      trial: index + 1,
    })),
  );
  let next = 0;
  const worker = async (): Promise<void> => {
    for (;;) {
      const job = jobs[next++];
      if (!job) return;
      const { loaded, trial } = job;
      const now = balanceOf(await api.balance());
      if (
        !stopped &&
        start.weekly !== null &&
        now.weekly !== null &&
        start.weekly - now.weekly >= opts.maxWeeklyPercent
      ) {
        stopped = `suite ceiling: ${start.weekly - now.weekly}% of the week used (max ${opts.maxWeeklyPercent}%)`;
      }
      const capacity =
        (now.session !== null && now.session <= 1) ||
        (now.weekly !== null && now.weekly <= 1)
          ? `${CAPACITY_SKIP}: session or weekly allowance spent`
          : undefined;
      const skip = stopped ?? capacity;
      const result: TrialResult = skip
        ? {
            ...base,
            taskId: loaded.task.id,
            trial,
            taskHash: loaded.taskHash,
            status: 'skipped',
            ...(stopped ? {} : { ended: 'capacity' as const }),
            reason: skip,
            continues: 0,
            runIds: [],
            startedAt: new Date().toISOString(),
            finishedAt: new Date().toISOString(),
          }
        : await runTrial(api, opts, loaded, trial, base);
      results.push(result);
      if (!stopped && !skip && result.status === 'skipped')
        stopped = result.reason;
      await writeFile(
        path.join(resultsDir, `${loaded.task.id}-${trial}.json`),
        `${JSON.stringify(result, null, 2)}\n`,
      );
      opts.log(
        `${loaded.task.id} #${trial}: ${result.status}${result.failure ? ` [${result.failure}]` : ''}${result.reason ? ` (${result.reason})` : ''}${result.promptTokens !== undefined ? ` · ${result.promptTokens} prompt tokens · ${result.minutes} min` : ''}`,
      );
    }
  };
  const workers = Math.max(1, Math.min(opts.parallel ?? 1, jobs.length));
  await Promise.all(Array.from({ length: workers }, () => worker()));
  const order = new Map(
    jobs.map((job, index) => [`${job.loaded.task.id}#${job.trial}`, index]),
  );
  results.sort(
    (a, b) =>
      (order.get(`${a.taskId}#${a.trial}`) ?? 0) -
      (order.get(`${b.taskId}#${b.trial}`) ?? 0),
  );

  meta.finishedAt = new Date().toISOString();
  if (stopped) meta.stopped = stopped;
  await writeMeta();
  return { resultsDir, results };
}
