/**
 * `run_terminal` tool: jailed cwd, policy, and structured exit output.
 */

import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { TERMINAL_WINDOW, type ToolContext } from '@agent/agent-models';

import {
  MASKED_CHECK_NOTE,
  RUN_TERMINAL_TRAITS,
  isCheckCommand,
  namesCheck,
  onlyTrimmed,
  terminalRan,
} from '../traits';
import { WORKSPACE_GLOBAL, type Tool } from '../types';
import { commandEnv } from './command-env';
import {
  approvalOptionsFor,
  evaluateCommand,
  type CommandHost,
  type CommandVerdict,
} from './command-policy';
import { asString } from './fs';
import { detectShell, shellArgs, shellNote, type TerminalShell } from './shell';

/** This machine's shell (shell.ts), read once when the engine loads. */
export const TERMINAL_SHELL: TerminalShell = detectShell();

const COMMAND_HOST: CommandHost = {
  platform: process.platform,
  shell: TERMINAL_SHELL.kind,
  temp: tmpdir(),
};

/** Only bash can report the exit code of a check that is piped into `tail`. */
function countsAsCheck(command: string): boolean {
  return (
    isCheckCommand(command) &&
    (TERMINAL_SHELL.kind === 'bash' || !onlyTrimmed(command))
  );
}

const NO_WORKSPACE = 'No workspace is bound to this run';
const GO_ON =
  'Do the rest of the task without it, and say in your answer which step still needs the user.';

function judge(command: string, root: string, ctx: ToolContext): CommandVerdict {
  return evaluateCommand(command, root, ctx.approvalRules?.() ?? [], COMMAND_HOST);
}

/** Why the command cannot run, or null when it may run or the user can be asked. */
function refusal(verdict: CommandVerdict, ctx: ToolContext): string | null {
  if (verdict.verdict === 'deny') return `Command blocked: ${verdict.reason}`;
  if (verdict.verdict === 'allow' || ctx.requestApproval) return null;
  const why = verdict.asks.map(({ reason }) => reason).join(', and ');
  return `Command not run: it needs the user's approval because ${why}. Nobody can give it in this run. ${GO_ON}`;
}

export const runTerminalTool: Tool = {
  definition: {
    type: 'function',
    function: {
      name: 'run_terminal',
      description: `Run a command in the open workspace folder (compile, test, build, etc.). cwd is always the workspace root. Output is capped, keeping its start and its end (where errors and summaries are). ${shellNote(TERMINAL_SHELL)}`,
      parameters: {
        type: 'object',
        properties: {
          command: {
            type: 'string',
            description: 'Shell command to run in the workspace root.',
          },
          timeoutSec: {
            type: 'integer',
            description: `Optional: seconds before the command is killed. Default ${TERMINAL_WINDOW.timeoutMs / 1000}; up to ${TERMINAL_WINDOW.maxTimeoutMs / 1000} for a long build or full test suite. Never start servers or watch modes: they do not exit.`,
          },
        },
        required: ['command'],
        additionalProperties: false,
      },
    },
  },
  guidance: {
    whenToUse: [
      'You need that project’s compile, test, build, or other scripts after an edit.',
      'The user wants a file that is not plain text (a Word file, PDF, spreadsheet, image, …): run a script that writes it.',
    ],
    whenNotToUse: [
      'Reading, searching, or dumping files — use glob, grep, and read_file instead.',
      'Commands that target a different folder or a parent directory.',
    ],
    usage: [
      'cwd is the open folder. Do not cd to a parent of the workspace.',
      'Use the project’s real commands (from AGENTS.md, package scripts, Makefile, cargo, pytest, …). Prefer this folder’s named check over a guessed command.',
      'Do not cat/type/Get-Content/head/tail files; those are blocked — use read_file.',
      'The result includes cwd, exit code, and capped stdout/stderr. Use that to repair.',
    ],
  },
  availability: WORKSPACE_GLOBAL,
  traits: {
    ...RUN_TERMINAL_TRAITS,
    isCheck: (args) => countsAsCheck(asString(args.command)),
  },
  risk: 'exec',
  stage: 'exec',

  ownsTimeout: true,

  classify: (result) => {
    const exit = /^exit (\d+)$/.exec(result.split('\n', 2)[1] ?? '');
    return exit
      ? { outcome: 'ok', exitCode: Number(exit[1]) }
      : { outcome: 'error' };
  },
  admit: (args, ctx) => {
    const root = ctx.workspaceRoot;
    return root ? refusal(judge(asString(args.command), root, ctx), ctx) : NO_WORKSPACE;
  },
  execute: async (args, ctx) => {
    const root = ctx.workspaceRoot;
    if (!root) return NO_WORKSPACE;
    const command = asString(args.command).trim();
    // Again, not only in `admit`: an approval given since then may cover it.
    const verdict = judge(command, root, ctx);
    const refused = refusal(verdict, ctx);
    if (refused) return refused;
    if (verdict.verdict === 'ask' && ctx.requestApproval) {
      const { action } = await ctx.requestApproval({
        command,
        kind: 'command',
        asks: verdict.asks,
        options: approvalOptionsFor(verdict.asks),
      });
      if (action === 'deny') return `Command not run: the user declined. ${GO_ON}`;
    }
    const result = await runCommand(
      command,
      root,
      ctx.signal,
      TERMINAL_WINDOW.maxChars,
      terminalTimeoutMs(args.timeoutSec),
    );

    return namesCheck(command) && !countsAsCheck(command) && terminalRan(result)
      ? `${result}\n\n${MASKED_CHECK_NOTE}`
      : result;
  },
};

function killProcessTree(pid: number): void {
  if (process.platform === 'win32') {
    spawn('taskkill', ['/PID', String(pid), '/T', '/F'], {
      stdio: 'ignore',
      windowsHide: true,
    }).unref();
    return;
  }
  try {
    process.kill(-pid, 'SIGKILL');
  } catch {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
    }
  }
}

export function createOutputCapture(
  maxChars: number,
  headChars: number = TERMINAL_WINDOW.headChars,
) {
  const head = Math.min(headChars, Math.floor(maxChars / 2));
  const tailMax = maxChars - head;
  let start = '';
  let tail = '';
  let total = 0;
  return {
    append(text: string): void {
      total += text.length;
      if (start.length < head) {
        const room = head - start.length;
        start += text.slice(0, room);
        text = text.slice(room);
      }
      if (text) tail = (tail + text).slice(-tailMax);
    },
    text(): string {
      const cut = total - start.length - tail.length;
      if (cut <= 0) return start + tail;
      return `${start}\n… (${cut} characters of output cut here; the start and the end are kept) …\n${tail}`;
    },
  };
}

export function terminalTimeoutMs(timeoutSec: unknown): number {
  if (
    typeof timeoutSec !== 'number' ||
    !Number.isFinite(timeoutSec) ||
    timeoutSec <= 0
  ) {
    return TERMINAL_WINDOW.timeoutMs;
  }
  return Math.min(
    TERMINAL_WINDOW.maxTimeoutMs,
    Math.max(1_000, Math.round(timeoutSec * 1000)),
  );
}

/** Git Bash silently cuts a `-c` command near 8 KB. A script given on standard input is often longer. */
const GIT_BASH_COMMAND_MAX_BYTES = 7_000;

async function runCommand(
  command: string,
  cwd: string,
  signal: AbortSignal,
  maxChars: number,
  timeoutMs: number,
): Promise<string> {
  const pipefail = onlyTrimmed(command);
  const run = (args: string[]) =>
    spawnInWorkspace(args, cwd, signal, maxChars, timeoutMs);
  if (
    process.platform !== 'win32' ||
    TERMINAL_SHELL.kind !== 'bash' ||
    Buffer.byteLength(command) <= GIT_BASH_COMMAND_MAX_BYTES
  )
    return run(shellArgs(TERMINAL_SHELL, command, pipefail));
  const file = path.join(tmpdir(), `agent-command-${randomUUID()}.sh`);
  await writeFile(file, `${command}\n`, 'utf8');
  try {
    return await run([...(pipefail ? ['-o', 'pipefail'] : []), file]);
  } finally {
    await rm(file, { force: true });
  }
}

function spawnInWorkspace(
  shellArguments: string[],
  cwd: string,
  signal: AbortSignal,
  maxChars: number,
  timeoutMs: number,
): Promise<string> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new Error('Run cancelled'));
      return;
    }
    const child = spawn(TERMINAL_SHELL.file, shellArguments, {
      cwd,
      env: commandEnv(),
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
    });
    const output = createOutputCapture(maxChars);
    let settled = false;
    const append = (chunk: Buffer | string) => output.append(chunk.toString());
    child.stdout.on('data', append);
    child.stderr.on('data', append);

    const bodyText = () => output.text();

    const finish = (error?: Error, value?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      if (error) reject(error);
      else resolve(value ?? '');
    };

    const onAbort = () => {
      if (child.pid) killProcessTree(child.pid);
      finish(new Error('Run cancelled'));
    };

    const timer = setTimeout(() => {
      if (child.pid) killProcessTree(child.pid);
      finish(
        undefined,
        `cwd: ${cwd}\nexit timeout\n${bodyText()}\n\n(run_terminal killed after ${Math.round(timeoutMs / 1000)}s${
          timeoutMs < TERMINAL_WINDOW.maxTimeoutMs
            ? `; if the command is a long build or test run, run it again with timeoutSec up to ${TERMINAL_WINDOW.maxTimeoutMs / 1000}`
            : ''
        })`.trimEnd(),
      );
    }, timeoutMs);

    signal.addEventListener('abort', onAbort, { once: true });
    child.on('error', (error) => finish(error));
    child.on('close', (code, killSignal) => {
      if (signal.aborted) {
        finish(new Error('Run cancelled'));
        return;
      }
      const status =
        killSignal != null ? `signal ${killSignal}` : `exit ${code ?? 0}`;
      finish(undefined, `cwd: ${cwd}\n${status}\n${bodyText()}`.trimEnd());
    });
  });
}
