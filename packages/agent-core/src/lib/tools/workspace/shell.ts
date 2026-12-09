import { existsSync } from 'node:fs';
import path from 'node:path';

/**
 * The shell run_terminal hands a command to. bash wherever it exists,
 * because models write bash: Git Bash on Windows (git is required anyway,
 * and its installer ships bash), bash on PATH elsewhere. PowerShell is the
 * Windows fallback and /bin/sh the Unix one. cmd.exe is never used: models
 * do not write cmd, and its quoting broke their commands.
 */
export type TerminalShell =
  | { kind: 'bash'; file: string }
  | { kind: 'powershell'; file: string }
  | { kind: 'sh'; file: string };

/** What the choice reads from the machine, so it can be decided without touching it. */
export type ShellFacts = {
  platform: NodeJS.Platform;
  env: Readonly<Record<string, string | undefined>>;
  exists: (file: string) => boolean;
};

/** Where Git for Windows puts bash.exe, relative to the folder that holds git.exe. */
const GIT_BASH_FROM_GIT_DIR = [
  ['..', 'bin', 'bash.exe'], // Git\cmd\git.exe
  ['bash.exe'], // Git\bin\git.exe
  ['..', '..', 'bin', 'bash.exe'], // Git\mingw64\bin\git.exe
];

/** The variable's value, whatever its case on Windows (`Path`, `PATH`). */
function envValue(env: ShellFacts['env'], name: string): string | undefined {
  const key = Object.keys(env).find((each) => each.toLowerCase() === name.toLowerCase());
  return key === undefined ? undefined : env[key];
}

/**
 * Git Bash, found from git.exe on PATH, then from the standard install
 * folders. Only Git's own bin\bash.exe: it sets up the PATH for the Unix
 * tools. A bare bash.exe on PATH may be WSL's, which runs a different machine.
 */
function gitBash({ env, exists }: ShellFacts): string | null {
  const win = path.win32;
  const fromPath = (envValue(env, 'PATH') ?? '')
    .split(';')
    .filter((dir) => dir && exists(win.join(dir, 'git.exe')))
    .flatMap((dir) => GIT_BASH_FROM_GIT_DIR.map((parts) => win.resolve(dir, ...parts)));
  const installed = ['ProgramFiles', 'ProgramW6432', 'ProgramFiles(x86)']
    .map((name) => envValue(env, name))
    .filter((dir): dir is string => Boolean(dir))
    .map((dir) => win.join(dir, 'Git', 'bin', 'bash.exe'));
  const local = envValue(env, 'LOCALAPPDATA');
  if (local) installed.push(win.join(local, 'Programs', 'Git', 'bin', 'bash.exe'));
  return [...fromPath, ...installed].find(exists) ?? null;
}

/** Pure: the shell these facts call for. */
export function resolveShell(facts: ShellFacts): TerminalShell {
  if (facts.platform === 'win32') {
    const bash = gitBash(facts);
    if (bash) return { kind: 'bash', file: bash };
    const root = envValue(facts.env, 'SystemRoot') ?? 'C:\\Windows';
    const powershell = path.win32.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    return { kind: 'powershell', file: facts.exists(powershell) ? powershell : 'powershell.exe' };
  }
  const bash = (envValue(facts.env, 'PATH') ?? '')
    .split(':')
    .filter(Boolean)
    .map((dir) => path.posix.join(dir, 'bash'))
    .find(facts.exists);
  return bash ? { kind: 'bash', file: bash } : { kind: 'sh', file: '/bin/sh' };
}

/** This machine's shell. Read once, when the engine loads, like the rest of its environment. */
export function detectShell(): TerminalShell {
  return resolveShell({ platform: process.platform, env: process.env, exists: existsSync });
}

/**
 * The arguments that run `command` in `shell`, passed without a second
 * shell in between. PowerShell gets the command base64-encoded: its own
 * command-line parsing mangles quotes.
 */
export function shellArgs(shell: TerminalShell, command: string): string[] {
  switch (shell.kind) {
    case 'bash':
    case 'sh':
      return ['-c', command];
    case 'powershell':
      return ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(command, 'utf16le').toString('base64')];
  }
}

/** The shell as the model and the person read it. */
export function shellName(shell: TerminalShell, platform: NodeJS.Platform = process.platform): string {
  switch (shell.kind) {
    case 'bash':
      return platform === 'win32' ? 'Git Bash' : 'bash';
    case 'powershell':
      return 'Windows PowerShell';
    case 'sh':
      return '/bin/sh';
  }
}

/** What the run_terminal description says about the shell, so the model writes the right syntax. */
export function shellNote(shell: TerminalShell, platform: NodeJS.Platform = process.platform): string {
  switch (shell.kind) {
    case 'bash':
      return platform === 'win32'
        ? 'Commands run in Git Bash: use bash syntax. Windows paths work as C:/x or /c/x.'
        : 'Commands run in bash.';
    case 'powershell':
      return 'Commands run in Windows PowerShell: use PowerShell syntax ($env:NAME, ;, Remove-Item). Bash syntax does not work.';
    case 'sh':
      return 'Commands run in /bin/sh (POSIX sh, not bash): no [[ ]], arrays or {a,b}.';
  }
}
