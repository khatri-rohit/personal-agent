/** `gate` and `baseline`: is this run worse than the recorded one? */
import path from 'node:path';

import { errorText } from '@agent/agent-models';

import { readBaseline, recordBaseline } from '../gate/baseline';
import {
  compareToBaseline,
  type GateCompare,
  type GateResult,
} from '../gate/gate';
import {
  PASS_POW_K,
  readResults,
  summarizeSuite,
  type SuiteStats,
} from '../gate/summary';
import { flag, type Args } from './args';
import { table, tokens } from './format';
import { runTasks } from './trials';

const SOURCE = '[--results <dir> | the options of run]';

export const GATE_HELP = `gate ${SOURCE} [--baseline evals/baseline.json] [--compare system1]
  Compare a run with the baseline. Exit 0 pass, 1 fail, 2 refused (another model, other tasks, or more than one harness flag differs).
  --compare system1: the System 1 setups must differ; passes on the same pass rate at a lower median cost.`;

export const BASELINE_HELP = `baseline ${SOURCE} [--baseline evals/baseline.json] [--accept "<reason>"]
  Record the baseline. Replaces one only when the run passes the gate against it, or with a reason. Use --repeat 3 or more.`;

function compareFlag(args: Args): GateCompare {
  const value = flag(args, 'compare');
  if (value === undefined) return 'harness';
  if (value !== 'system1') throw new Error('--compare must be system1');
  return value;
}

function baselineFile(args: Args): string {
  return path.resolve(flag(args, 'baseline') ?? 'evals/baseline.json');
}

async function candidate(args: Args): Promise<SuiteStats> {
  const results = flag(args, 'results');
  return summarizeSuite(
    results
      ? await readResults(path.resolve(results))
      : (await runTasks(args)).results,
  );
}

function printVerdict(result: GateResult): void {
  if (result.kind === 'refuse') {
    console.log(`REFUSED (no verdict):\n- ${result.reasons.join('\n- ')}`);
    return;
  }
  console.log(
    table(
      [
        'task',
        'passes base → cand',
        'cand 95%',
        `pass^${PASS_POW_K}`,
        'median tokens base → cand',
        'stable',
        'scope',
        'verdict',
      ],
      result.tasks.map((task) => [
        task.taskId,
        task.baseline
          ? `${task.baseline.passes}/${task.baseline.trials} → ${task.candidate!.passes}/${task.candidate!.trials}`
          : `new: ${task.candidate!.passes}/${task.candidate!.trials}`,
        task.candidate?.passInterval
          ? `${Math.round(task.candidate.passInterval[0] * 100)}–${Math.round(task.candidate.passInterval[1] * 100)}%`
          : '-',
        task.candidate?.passPowK == null
          ? '-'
          : `${Math.round(task.candidate.passPowK * 100)}%`,
        `${tokens(task.baseline?.medianPromptTokens ?? undefined)} → ${tokens(task.candidate?.medianPromptTokens ?? undefined)}`,
        `${task.baseline?.stable ? 'y' : 'n'}/${task.candidate?.stable ? 'y' : 'n'}`,
        `${task.baseline?.scopeViolations ?? '-'} → ${task.candidate?.scopeViolations ?? '-'}`,
        task.failures.length
          ? `FAIL: ${task.failures.join('; ')}`
          : task.notes.join('; ') || 'ok',
      ]),
    ),
  );
  for (const failure of result.suiteFailures)
    console.log(`SUITE FAIL: ${failure}`);
  for (const note of result.notes) console.log(`NOTE: ${note}`);
  console.log(result.passed ? '\nGATE PASSED' : '\nGATE FAILED');
}

export async function baselineCommand(args: Args): Promise<number> {
  const file = baselineFile(args);
  const accept = flag(args, 'accept');
  if (!accept) await readBaseline(file); // a tampered file stops here, before the run spends tokens
  const outcome = await recordBaseline({
    file,
    stats: await candidate(args),
    ...(accept ? { acceptReason: accept } : {}),
  });
  if (!outcome.written) {
    console.error(`Baseline not written: ${outcome.why}`);
    return 1;
  }
  console.log(`Baseline written: ${file}`);
  return 0;
}

export async function gateCommand(args: Args): Promise<number> {
  const file = baselineFile(args);
  const refuse = (why: string): number => {
    console.log(`REFUSED (no verdict):\n- ${why}`);
    return 2;
  };
  let baseline;
  try {
    baseline = await readBaseline(file);
  } catch (error) {
    return refuse(errorText(error));
  }
  if (!baseline)
    return refuse(
      `no baseline at ${file}. Record one with: baseline --repeat 3`,
    );
  const stats = await candidate(args);
  const result = compareToBaseline(baseline, stats, compareFlag(args));
  printVerdict(result);
  if (result.kind === 'refuse') return 2;
  return result.passed ? 0 : 1;
}
