/**
 * Eval CLI entry: trials, gate, analyze, and validate commands.
 * Uses exitCode instead of process.exit so Windows can flush fetch sockets.
 */
import { ANALYZE_HELP, analyzeCommand } from './analyze';
import { parseArgs, type Args } from './args';
import { BASELINE_HELP, GATE_HELP, baselineCommand, gateCommand } from './gate';
import { METRICS_HELP, metricsCommand } from './metrics';
import { RUNS_HELP, runsCommand } from './runs';
import { RUN_HELP, runCommand } from './trials';
import { VALIDATE_HELP, validateCommand } from './validate';

type Command = { help: string; run: (args: Args) => Promise<void | number> };

const COMMANDS: Record<string, Command> = {
  run: { help: RUN_HELP, run: runCommand },
  validate: { help: VALIDATE_HELP, run: validateCommand },
  gate: { help: GATE_HELP, run: gateCommand },
  baseline: { help: BASELINE_HELP, run: baselineCommand },
  runs: { help: RUNS_HELP, run: runsCommand },
  metrics: { help: METRICS_HELP, run: metricsCommand },
  analyze: { help: ANALYZE_HELP, run: analyzeCommand },
};

function usage(): string {
  return [
    'npm run eval -- <command> [options]',
    '',
    ...Object.values(COMMANDS).map((command) => command.help),
  ].join('\n');
}

async function main(): Promise<number> {
  const [name, ...rest] = process.argv.slice(2);
  const command = name ? COMMANDS[name] : undefined;
  const args = parseArgs(rest);
  if (!command || args.flags.has('help')) {
    console.log(command ? command.help : usage());
    return command || name === undefined || name === '--help' ? 0 : 1;
  }
  return (await command.run(args)) ?? 0;
}

main().then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  },
);
