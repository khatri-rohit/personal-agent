/** Aggregate trial statistics into suite summaries. */
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

import { flagSetKey, SUITE_META_FILE, type SuiteRunMeta, type TrialResult } from '../runner/runner.js';
import type { TaskSuite } from '../runner/task.js';

/** Spread (max ÷ min prompt tokens) above this marks a task unstable: no token verdict. */
export const UNSTABLE_SPREAD = 2;

export type TaskStats = {
  taskId: string;
  taskHash: string;
  trials: number;
  passes: number;
  errors: number;
  passRate: number;
  medianPromptTokens: number | null;
  medianMinutes: number | null;
  medianCostUsd?: number | null;
  medianCalls?: number | null;
  medianP90PromptPerCall?: number | null;
  spread: number | null;
  stable: boolean;
  scopeViolations: number;
  passInterval?: [number, number];
  passPowK?: number | null;
  costPerSuccess?: number | null;
  overBudget?: number;
};

/** k for pass^k: three runs in a row, the consistency a person notices. */
export const PASS_POW_K = 3;

/** 95% Wilson score interval for `passes` of `trials`. */
export function wilsonInterval(passes: number, trials: number, z = 1.96): [number, number] {
  if (trials === 0) return [0, 1];
  const p = passes / trials;
  const z2 = z * z;
  const center = (p + z2 / (2 * trials)) / (1 + z2 / trials);
  const half = (z * Math.sqrt((p * (1 - p)) / trials + z2 / (4 * trials * trials))) / (1 + z2 / trials);
  return [Math.max(0, center - half), Math.min(1, center + half)];
}

/** Unbiased pass^k from c passes of n trials: C(c,k) / C(n,k). Null when n < k. */
export function passPow(passes: number, trials: number, k = PASS_POW_K): number | null {
  if (trials < k) return null;
  let value = 1;
  for (let i = 0; i < k; i++) value *= (passes - i) / (trials - i);
  return Math.max(0, value);
}

export type SuiteStats = {
  suite?: TaskSuite;
  model: string;
  seedHash: string;
  harnessSha: string;
  harnessDirty: string | null;
  system1Setup: string;
  harnessFlags?: Record<string, boolean>;
  tasks: Record<string, TaskStats>;
  passRate: number;
};

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** Trial results of one suite run (`<results>/<task>-<n>.json`; the meta file excluded). */
export async function readResults(dir: string): Promise<TrialResult[]> {
  const files = (await readdir(dir)).filter((file) => file.endsWith('.json') && file !== SUITE_META_FILE);
  const results: TrialResult[] = [];
  for (const file of files.sort()) {
    results.push(JSON.parse(await readFile(path.join(dir, file), 'utf8')) as TrialResult);
  }
  return results;
}

/**
 * A suite run's meta and trials. `meta` is null for folders written before
 * the meta file existed (or an unreadable one); the trials are still read.
 */
export async function readSuiteRun(dir: string): Promise<{ id: string; meta: SuiteRunMeta | null; results: TrialResult[] }> {
  let meta: SuiteRunMeta | null = null;
  try {
    const raw = JSON.parse(await readFile(path.join(dir, SUITE_META_FILE), 'utf8')) as Partial<SuiteRunMeta>;
    if (typeof raw.label === 'string' && Array.isArray(raw.tasks)) meta = raw as SuiteRunMeta;
  } catch {
    meta = null;
  }
  return { id: path.basename(dir), meta, results: await readResults(dir) };
}

/** Suite runs under `<evalHome>/results`, newest first (folder names start with an ISO stamp). */
export async function listSuiteRuns(resultsRoot: string): Promise<string[]> {
  try {
    const entries = await readdir(resultsRoot, { withFileTypes: true });
    return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort().reverse();
  } catch {
    return [];
  }
}

/** Per-task stats of one suite run. Throws if trials disagree on suite, model, seed or harness. */
export function summarizeSuite(results: TrialResult[]): SuiteStats {
  const ran = results.filter((result) => result.status !== 'skipped');
  if (ran.length === 0) throw new Error('No trials ran in these results (all skipped).');
  const first = ran[0]!;
  for (const result of ran) {
    for (const key of ['suite', 'model', 'seedHash', 'harnessSha', 'harnessDirty'] as const) {
      if (result[key] !== first[key]) throw new Error(`Results mix ${key} values (${first[key]} vs ${result[key]}).`);
    }
  }
  const setups = new Set(ran.flatMap((result) => (result.system1Setup ? [result.system1Setup] : [])));
  if (setups.size > 1) throw new Error(`Results mix System 1 setups (${[...setups].join(', ')}).`);
  const flagSets = new Map(
    ran.flatMap((result) => (result.harnessFlags ? [[flagSetKey(result.harnessFlags), result.harnessFlags] as const] : [])),
  );
  if (flagSets.size > 1) throw new Error(`Results mix harness flag sets: ${[...flagSets.keys()].join(' | ')}`);
  const byTask = new Map<string, TrialResult[]>();
  for (const result of ran) byTask.set(result.taskId, [...(byTask.get(result.taskId) ?? []), result]);

  const tasks: Record<string, TaskStats> = {};
  for (const [taskId, trials] of byTask) {
    const hashes = new Set(trials.map((trial) => trial.taskHash));
    if (hashes.size > 1) throw new Error(`Task ${taskId} changed during the run (several task hashes).`);
    const passing = trials.filter((trial) => trial.status === 'passed');
    const tokens = trials
      .map((trial) => trial.promptTokens)
      .filter((value): value is number => typeof value === 'number' && value > 0);
    const spread = tokens.length > 0 ? Math.max(...tokens) / Math.min(...tokens) : null;
    tasks[taskId] = {
      taskId,
      taskHash: trials[0]!.taskHash,
      trials: trials.length,
      passes: passing.length,
      errors: trials.filter((trial) => trial.status === 'error').length,
      passRate: passing.length / trials.length,
      medianPromptTokens: median(
        passing.map((trial) => trial.promptTokens).filter((value): value is number => typeof value === 'number'),
      ),
      medianMinutes: median(
        passing.map((trial) => trial.minutes).filter((value): value is number => typeof value === 'number'),
      ),
      medianCostUsd:
        passing.length > 0 && passing.every((trial) => typeof trial.cost?.costUsd === 'number')
          ? median(passing.map((trial) => trial.cost!.costUsd!))
          : null,
      medianCalls: median(
        passing.map((trial) => trial.cost?.calls).filter((value): value is number => typeof value === 'number'),
      ),
      medianP90PromptPerCall: median(
        passing
          .map((trial) => trial.cost?.p90PromptPerCall)
          .filter((value): value is number => typeof value === 'number'),
      ),
      spread,
      stable: trials.length >= 2 && spread !== null && spread <= UNSTABLE_SPREAD,
      scopeViolations: trials.reduce((sum, trial) => sum + (trial.scopeViolations?.length ?? 0), 0),
      passInterval: wilsonInterval(passing.length, trials.length),
      passPowK: passPow(passing.length, trials.length),
      costPerSuccess: (() => {
        const graded = trials.filter((trial) => trial.status !== 'error');
        return passing.length > 0 && graded.every((trial) => typeof trial.cost?.costUsd === 'number')
          ? graded.reduce((sum, trial) => sum + trial.cost!.costUsd!, 0) / passing.length
          : null;
      })(),
      overBudget: trials.filter((trial) => trial.budgetOk === false).length,
    };
  }
  return {
    suite: first.suite,
    model: first.model,
    seedHash: first.seedHash,
    harnessSha: first.harnessSha,
    harnessDirty: first.harnessDirty,
    system1Setup: [...setups][0] ?? 'unrecorded',
    ...(flagSets.size === 1 ? { harnessFlags: [...flagSets.values()][0]! } : {}),
    tasks,
    passRate: ran.filter((result) => result.status === 'passed').length / ran.length,
  };
}
