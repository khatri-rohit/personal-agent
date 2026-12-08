import { spawn } from 'node:child_process';

import { TERMINAL_WINDOW } from '@agent/agent-models';

import {
  MASKED_CHECK_NOTE,
  RUN_TERMINAL_TRAITS,
  exitCodeMasked,
  namesCheck,
  terminalRan,
} from '../traits';
import type { Tool } from '../types';
import { WORKSPACE_GLOBAL } from '../types';
import { commandEnv } from './command-env';
import { approvalOptionsFor, evaluateCommand } from './command-policy';
import { asString } from './fs';
import {
  WORKSPACE_TERMINAL_MAX_CHARS,
  WORKSPACE_TERMINAL_TIMEOUT_MS,
} from './limits';

/**
 * The shell run_terminal hands commands to (`spawn` with `shell: true`):
 * cmd.exe on Windows (ComSpec), /bin/sh elsewhere. Named in the tool
 * description because models default to bash syntax, which cmd rejects.
 */
export function terminalShellNote(
  platform: NodeJS.Platform = process.platform,
): string {
  return platform === 'win32'
    ? 'Commands run in cmd.exe on Windows: use cmd syntax (&&, dir, set NAME=value). Bash loops, $VAR, `ls a b` and single-quoted arguments do not work.'
    : 'Commands run in /bin/sh.';
}

export const runTerminalTool: Tool = {
  definition: {
    type: 'function',
    function: {
      name: 'run_terminal',
      description: `Run a command in the open workspace folder (compile, test, build, etc.). cwd is always the workspace root. Output is capped, keeping its start and its end (where errors and summaries are). ${terminalShellNote()}`,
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
    ],
    whenNotToUse: [
      'Reading, searching, or dumping files — use glob, grep, and read_file instead.',
      'Commands that target a different folder or a parent directory.',
    ],
    usage: [
      'cwd is the open folder. Do not cd to a parent of the workspace.',
      'Use the project’s real commands (from AGENTS.md, package scripts, Makefile, cargo, pytest, …).',
      'Do not cat/type/Get-Content/head/tail files; those are blocked — use read_file.',
      'The result includes cwd, exit code, and capped stdout/stderr. Use that to repair.',
    ],
  },
  availability: WORKSPACE_GLOBAL,
  traits: RUN_TERMINAL_TRAITS,
  risk: 'exec',
  stage: 'exec',
  // Kills the whole process tree on its own timeout.
  ownsTimeout: true,
  // The second line is `exit <n>`, `exit timeout` or `signal <name>`; blocked and unbound runs return one line.
  classify: (result) => {
    const exit = /^exit (\d+)$/.exec(result.split('\n', 2)[1] ?? '');
    return exit
      ? { outcome: 'ok', exitCode: Number(exit[1]) }
      : { outcome: 'error' };
  },
  /**
   * The decision table's synchronous gate (command-policy.ts): deny verdicts
   * refuse here, uncounted; so does an ask with nobody to answer (the
   * isolated CLI run) — fail closed. An ask with the hook present proceeds
   * to execute, which resolves the prompt.
   */
  admit: (args, ctx) => {
    const root = ctx.workspaceRoot;
    if (!root) return 'No workspace is bound to this run';
    const verdict = evaluateCommand(
      asString(args.command),
      root,
      ctx.approvalRules?.() ?? [],
    );
    if (verdict.verdict === 'deny') {
      return `Command blocked: ${verdict.reason ?? 'denied by the command policy'}`;
    }
    if (verdict.verdict === 'ask' && !ctx.requestApproval) {
      return `Command not run: ${verdict.reason ?? "it needs the user's approval"}, and nobody can give it in this run. Do the rest of the task without it, and say in your answer which step still needs the user.`;
    }
    return null;
  },
  execute: async (args, ctx) => {
    const root = ctx.workspaceRoot;
    if (!root) return 'No workspace is bound to this run';
    const command = asString(args.command).trim();
    // Re-evaluated, not stashed: prompt actions only graduate ask→allow and
    // never touch deny, so the second verdict is equal or more permissive.
    const verdict = evaluateCommand(command, root, ctx.approvalRules?.() ?? []);
    if (verdict.verdict === 'deny') {
      return `Command blocked: ${verdict.reason ?? 'denied by the command policy'}`;
    }
    if (verdict.verdict === 'ask') {
      if (!ctx.requestApproval) {
        return `Command not run: it needs the user's approval and nobody can give it in this run. Do the rest of the task without it, and say in your answer which step still needs the user.`;
      }
      const answer = await ctx.requestApproval({
        command,
        kind: verdict.tier,
        ...(verdict.matchedRule ? { matchedRule: verdict.matchedRule } : {}),
        options: approvalOptionsFor(verdict),
      });
      if (answer.action === 'deny') {
        return `Command not run: the user declined. Do the rest of the task without it, and say in your answer which step still needs the user.`;
      }
    }
    const result = await runWorkspaceCommand(
      command,
      root,
      ctx.signal,
      WORKSPACE_TERMINAL_MAX_CHARS,
      terminalTimeoutMs(args.timeoutSec),
    );
    // A check whose exit code can be hidden does not verify edits (traits.ts isCheckCommand).
    return namesCheck(command) && exitCodeMasked(command) && terminalRan(result)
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
      /* already gone */
    }
  }
}

/**
 * Captures a command's output within `maxChars`, keeping the start and the
 * end: builds and tests print what matters (errors, the summary, the exit
 * reason) last, so cutting only the end hid exactly that. The middle is
 * dropped with a marker that says how much. Memory stays bounded however
 * much the command prints.
 */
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

/** The command timeout: the default, or `timeoutSec` within [1s, the maximum]. */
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

function runWorkspaceCommand(
  command: string,
  cwd: string,
  signal: AbortSignal,
  maxChars: number = WORKSPACE_TERMINAL_MAX_CHARS,
  timeoutMs: number = WORKSPACE_TERMINAL_TIMEOUT_MS,
): Promise<string> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(new Error('Run cancelled'));
      return;
    }
    const child = spawn(command, {
      cwd,
      // Never the host's secrets or settings (command-env.ts).
      env: commandEnv(),
      shell: true,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
    });
    const output = createOutputCapture(maxChars);
    let settled = false;
    const append = (chunk: Buffer | string) => output.append(chunk.toString());
    child.stdout?.on('data', append);
    child.stderr?.on('data', append);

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
