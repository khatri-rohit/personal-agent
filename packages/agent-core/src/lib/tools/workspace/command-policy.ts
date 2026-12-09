import path from 'node:path';

import type { ApprovalAction, ApprovalOption, ApprovalRule } from '@agent/agent-models';

import { isOutboundHttpShellCommand } from '../web/trust';
import { tokenizeCommand, type CommandSegment } from './command-tokenizer';
import { isProtectedFile } from './path';
import type { TerminalShell } from './shell';

/**
 * The one decision table every spawn passes through (foreground and
 * background). Pure: no I/O, no env — the caller passes the workspace root,
 * the live allow rules and the host. Precedence per segment:
 * deny > allow rules > ask; across segments any deny wins, then any ask.
 * A line that fails to tokenize fails safe to ask — never silently allowed.
 *
 * Navigation is context, not an effect: a `cd` segment moves the folder
 * later segments run from and never asks by itself. The segment that then
 * runs from outside the workspace is what asks.
 */

/**
 * Where a command runs. Two separate facts: the OS decides what a path
 * means (drive letters, case), the shell decides how the command line is
 * read (Git Bash turns `/c/x` into `C:\x`).
 */
export type CommandHost = { platform: NodeJS.Platform; shell: TerminalShell['kind'] };

export type CommandVerdictTier = 'command' | 'path' | 'network';

export type CommandVerdict = {
  verdict: 'allow' | 'ask' | 'deny';
  tier: CommandVerdictTier;
  /** Deny: the refusal reason. Ask: why the user's answer is needed. */
  reason?: string;
  /** Ask: what "always allow" graduates — a command token prefix, or the resolved path. */
  matchedRule?: string[];
};

/**
 * The deny tier: the settings-managed seed, never weakened by any prompt.
 * Destructive commands; shell readers and write bypasses, which must go
 * through the path-jailed file tools; machine state; credential paths.
 * Patterns run per segment against its quote-stripped tokens (the tokenizer
 * already split the operators), so quoting cannot bypass them.
 */
const DENIED_PATTERNS: { pattern: RegExp; reason: string }[] = [
  { pattern: /\brm\s+-[a-zA-Z]*f[a-zA-Z]*\s+\/(\s|$)/i, reason: 'refuses rm -rf /' },
  { pattern: /\brm\s+-[a-zA-Z]*r[a-zA-Z]*f[a-zA-Z]*\s+\/(\s|$)/i, reason: 'refuses rm -rf /' },
  { pattern: /\bmkfs(\.| )/i, reason: 'refuses mkfs' },
  { pattern: /\bformat\s+[a-z]:/i, reason: 'refuses disk format' },
  {
    pattern: /\bdd\s+.*\bof\s*=\s*\/dev\//i,
    reason: 'refuses dd to a device',
  },
  // Read/search via shell bypasses path-jailed glob/grep/read_file.
  {
    pattern: /^(cat|head|tail|less|more)\s+/i,
    reason: 'use read_file / grep / glob instead of shell readers',
  },
  {
    pattern: /\bGet-Content\b/i,
    reason: 'use read_file instead of Get-Content',
  },
  {
    pattern: /^type\s+\S+/i,
    reason: 'use read_file instead of type',
  },
  // Write via shell bypasses path-jailed edit_file and its change report.
  {
    pattern:
      /\bnode\b[^;&|]*\s-(e|p)\b[^;&|]*(writeFile|writeFileSync|appendFile|appendFileSync|rmSync|unlinkSync|mkdirSync|rmdirSync)/i,
    reason: 'writes go through edit_file, not shell scripts',
  },
  {
    pattern: /\bsed\s+(-[a-zA-Z]*i[a-zA-Z]*\s|--in-place)/i,
    reason: 'writes go through edit_file, not sed -i',
  },
  {
    pattern: /^tee\s+[^;&|]*>/i,
    reason: 'writes go through edit_file, not tee',
  },
  {
    pattern: /^tee\s+(-a\s+)?\S+/i,
    reason: 'writes go through edit_file, not tee',
  },
  {
    pattern: /^out-file\s+\S+/i,
    reason: 'writes go through edit_file, not Out-File',
  },
  {
    pattern: /^set-content\s+\S+/i,
    reason: 'writes go through edit_file, not Set-Content',
  },
  {
    pattern: /^add-content\s+\S+/i,
    reason: 'writes go through edit_file, not Add-Content',
  },
];

/** Commands the deny tier refuses by name (first token, case-insensitive). */
const DENIED_COMMANDS = new Map<string, string>([
  ['reg', 'refuses registry edits (reg)'],
  ['sc', 'refuses service changes (sc)'],
  ['schtasks', 'refuses scheduled tasks (schtasks)'],
  ['nircmd', 'refuses keystroke injection (nircmd)'],
  ['autohotkey', 'refuses keystroke injection (autohotkey)'],
  ['runas', 'refuses to run as another user (runas)'],
  ['sudo', 'refuses to run as another user (sudo)'],
  ['doas', 'refuses to run as another user (doas)'],
  ['su', 'refuses to run as another user (su)'],
  ['systemctl', 'refuses service changes (systemctl)'],
  ['service', 'refuses service changes (service)'],
  ['launchctl', 'refuses service changes (launchctl)'],
  ['crontab', 'refuses scheduled tasks (crontab)'],
  ['osascript', 'refuses keystroke injection (osascript)'],
]);

/** Credential locations: denied outright, not asked about. */
const CREDENTIAL_PATH = /(^|[\\/])\.ssh([\\/]|$)/i;
/** This harness's secrets in its default home, however the path is spelled (`~`, `%USERPROFILE%`). */
const HARNESS_SECRETS = /(^|[\\/])personal-assistant[\\/](api-token|credentials\.json)$/i;
const AWS_CREDENTIALS = /(^|[\\/])\.aws[\\/]credentials([\\/]|$)/i;

/**
 * The ask tier's off-machine commands: they send something off the machine,
 * which a checkpoint cannot undo. curl, wget, Invoke-WebRequest and
 * Invoke-RestMethod are refused outright by the deny tier, not asked about.
 */
const OFF_MACHINE: { pattern: RegExp; triggers?: string[]; what: string }[] = [
  { pattern: /^git\b.*\bpush\b/i, triggers: ['push'], what: 'pushes to a remote repository' },
  { pattern: /^git\b.*\bsend-email\b/i, triggers: ['send-email'], what: 'sends email' },
  {
    pattern: /^(npm|pnpm|yarn|bun|npx|cargo|dotnet|nuget|poetry|twine|gem|vsce|ovsx|flit|hatch|uv)\b.*\b(publish|upload|push)\b/i,
    triggers: ['publish', 'upload', 'push'],
    what: 'publishes a package',
  },
  { pattern: /^docker\b.*\bpush\b/i, triggers: ['push'], what: 'pushes an image to a registry' },
  { pattern: /^(ssh|scp|sftp|rsync|ftp)\b/i, what: 'connects to another machine' },
  { pattern: /^gh\b/i, what: 'acts on GitHub with your account' },
  { pattern: /^(iwr|irm)\b/i, what: 'sends a web request' },
];

/** Variables that name folders outside the workspace (`%PATH%` and the like are not paths). */
const HOME_LIKE =
  /^(~([\\/]|$)|%(USERPROFILE|HOMEDRIVE|HOMEPATH|APPDATA|LOCALAPPDATA|TEMP|TMP|PROGRAMDATA|PROGRAMFILES[^%]*|WINDIR|SYSTEMROOT|PUBLIC|ONEDRIVE)%|\$\{?(HOME|TMPDIR)\b|\$env:(USERPROFILE|APPDATA|LOCALAPPDATA|TEMP|TMP|HOME))/i;

/** True when `resolved` is `root` itself or under it. */
function isInsideRoot(resolved: string, root: string, platform: NodeJS.Platform): boolean {
  const base = platform === 'win32' ? path.win32.resolve(root) : path.posix.resolve(root);
  return platform === 'win32'
    ? resolved.toLowerCase() === base.toLowerCase() || resolved.toLowerCase().startsWith(`${base.toLowerCase()}\\`)
    : resolved === base || resolved.startsWith(`${base}/`);
}

/**
 * A path token as the shell hands it on, made absolute. Git Bash on Windows
 * reads `/c/x` as `C:\x`; any other `/…` there is MSYS's own root (`/tmp`,
 * `/usr`), never the workspace, so it stays as written and counts as outside.
 */
function resolveToken(token: string, cwd: string, host: CommandHost): string {
  if (host.platform !== 'win32') return path.posix.resolve(cwd, token);
  if (host.shell === 'bash') {
    const drive = /^\/([a-zA-Z])(?:\/(.*))?$/.exec(token);
    if (drive) return path.win32.resolve(`${drive[1]!.toUpperCase()}:\\`, drive[2] ?? '');
    if (token.startsWith('/') && !token.startsWith('//')) return token;
  }
  return path.win32.resolve(cwd, token);
}

/**
 * True when the token is absolute for this host. In PowerShell a short
 * `/word` is a native program's switch (`/s`, `/create`); in bash every
 * `/…` is a path, as Git Bash converts it.
 */
function isAbsoluteToken(value: string, host: CommandHost): boolean {
  if (host.platform !== 'win32') return value.startsWith('/');
  if (/^[a-zA-Z]:[\\/]/.test(value) || value.startsWith('\\\\')) return true;
  if (!value.startsWith('/')) return false;
  return host.shell === 'bash' || !/^\/[\w?-]+$/.test(value);
}

/** A token that names a place outside `root`, or null. Switches and `HEAD..main` are not paths. */
function outsidePathValue(token: string, cwd: string, root: string, host: CommandHost): string | null {
  // `--out=../x`: the path is after the `=`.
  const value = token.includes('=') ? token.slice(token.lastIndexOf('=') + 1) : token;
  if (!value || /^[a-z][a-z0-9+.-]*:\/\//i.test(value)) return null; // URL
  if (HOME_LIKE.test(value)) return value;
  const escapes = /(^|[\\/])\.\.([\\/]|$)/.test(value);
  if (!isAbsoluteToken(value, host) && !escapes) return null;
  return isInsideRoot(resolveToken(value, cwd, host), root, host.platform) ? null : value;
}

/**
 * True when the segment only moves the working folder (`cd`, `chdir`,
 * `pushd`, `Set-Location`, and PowerShell's no-space `cd..`, `cd\`). It
 * touches nothing itself, so it never asks; the segment that then runs
 * from outside the workspace is what asks.
 */
function isNavigation(segment: CommandSegment): boolean {
  const first = segment.tokens[0]?.toLowerCase() ?? '';
  return (
    first === 'cd' ||
    first === 'chdir' ||
    first === 'pushd' ||
    first === 'set-location' ||
    first === 'cd..' ||
    first === 'chdir..' ||
    first === 'cd\\' ||
    first === 'cd/'
  );
}

/**
 * The folder a navigation segment moves to, or null when the segment is not
 * navigation or names no target. Each `run_terminal` call is a fresh shell
 * at the workspace root, so this only tracks one line. A target the
 * harness cannot resolve — an environment variable, `~` — is returned
 * unresolved, so it lands outside every workspace and the next segment
 * fails safe to ask instead of guessing.
 */
function navigationTarget(segment: CommandSegment, cwd: string, host: CommandHost): string | null {
  if (!isNavigation(segment)) return null;
  const first = segment.tokens[0]!.toLowerCase();
  // PowerShell's no-space forms: `cd..` is `cd ..`; `cd\` is the drive root.
  if (first === 'cd..' || first === 'chdir..') return resolveToken('..', cwd, host);
  if (first === 'cd\\' || first === 'cd/') {
    return host.platform === 'win32' ? path.win32.resolve(cwd, '\\') : '/';
  }
  // Flags start with `-` in bash and PowerShell (`Set-Location -Path x`);
  // `/c/x` is a folder in Git Bash, not a switch.
  const target = segment.tokens.slice(1).find((token) => !token.startsWith('-'));
  if (!target) return null;
  if (HOME_LIKE.test(target) || /%[^%]*%/.test(target) || /\$\{?\w/.test(target)) return target;
  return resolveToken(target, cwd, host);
}

/** Normalized absolute path for prefix comparison: forward slashes, lowercase on Windows, no trailing separator. */
function normalizeAbsPath(value: string, platform: NodeJS.Platform): string {
  const fwd = value.replace(/\\/g, '/');
  return (platform === 'win32' ? fwd.toLowerCase() : fwd).replace(/\/+$/, '');
}

/** A command rule matches when its tokens are a prefix of the segment's (case-insensitive). */
function matchesCommandRule(segment: CommandSegment, rules: readonly ApprovalRule[]): boolean {
  return rules.some((rule) => {
    if (rule.kind !== 'command' || rule.tokens.length === 0) return false;
    if (rule.tokens.length > segment.tokens.length) return false;
    return rule.tokens.every((token, i) => token.toLowerCase() === segment.tokens[i]?.toLowerCase());
  });
}

/** The tokens up to and including the first trigger word — what a session allow graduates. */
function tokensThroughTrigger(tokens: string[], triggers: string[]): string[] {
  const index = tokens.findIndex((token) => {
    const lower = token.toLowerCase();
    return triggers.some((trigger) => lower === trigger || lower.endsWith(`-${trigger}`));
  });
  return index < 0 ? tokens : tokens.slice(0, index + 1);
}

function offMachineMatch(segment: CommandSegment): { what: string; matchedRule: string[] } | null {
  // Joined tokens: quotes are gone, so `"git" push` cannot slip the anchor.
  const text = segment.tokens.join(' ');
  for (const rule of OFF_MACHINE) {
    if (!rule.pattern.test(text)) continue;
    const matchedRule = rule.triggers
      ? tokensThroughTrigger(segment.tokens, rule.triggers)
      : [segment.tokens[0] ?? ''];
    return { what: rule.what, matchedRule };
  }
  return null;
}

/** True when the resolved outside path is under a path rule's prefix. */
function coveredByPathRule(resolved: string, platform: NodeJS.Platform, rules: readonly ApprovalRule[]): boolean {
  const normalized = normalizeAbsPath(resolved, platform);
  return rules.some((rule) => {
    if (rule.kind !== 'path') return false;
    const prefix = normalizeAbsPath(rule.pathPrefix, platform);
    return normalized === prefix || normalized.startsWith(`${prefix}/`);
  });
}

function evaluateSegment(
  segment: CommandSegment,
  cwd: string,
  root: string,
  rules: readonly ApprovalRule[],
  host: CommandHost,
): CommandVerdict {
  const { platform } = host;
  // Patterns run against the joined quote-stripped tokens, never the raw
  // line: quoting a word must not slip an anchor.
  const text = segment.tokens.join(' ');
  // Deny tier — never weakened by any prompt.
  for (const test of DENIED_PATTERNS) {
    if (test.pattern.test(text)) {
      return { verdict: 'deny', tier: 'command', reason: test.reason };
    }
  }
  if (isOutboundHttpShellCommand(text)) {
    return { verdict: 'deny', tier: 'network', reason: 'refuses outbound HTTP from the shell; use web_fetch / web_search' };
  }
  const deniedCommand = DENIED_COMMANDS.get(segment.tokens[0]?.toLowerCase() ?? '');
  if (deniedCommand) return { verdict: 'deny', tier: 'command', reason: deniedCommand };
  for (const token of segment.tokens) {
    if (HARNESS_SECRETS.test(token) || isProtectedFile(resolveToken(token, cwd, host))) {
      return { verdict: 'deny', tier: 'path', reason: "refuses this harness's own secrets" };
    }
    if (CREDENTIAL_PATH.test(token) || AWS_CREDENTIALS.test(token)) {
      return { verdict: 'deny', tier: 'path', reason: 'refuses credential paths (.ssh, .aws/credentials)' };
    }
  }

  // Allow tier — token-prefix command rules.
  if (matchesCommandRule(segment, rules)) return { verdict: 'allow', tier: 'command' };

  // Navigation moves the folder later segments run from; it touches nothing
  // itself, so it never asks. Deny and credential checks above still apply
  // (`cd` into `.ssh` is refused like any other credential path).
  if (isNavigation(segment)) return { verdict: 'allow', tier: 'command' };

  // Ask tier — off-machine commands, then paths outside the workspace.
  const offMachine = offMachineMatch(segment);
  if (offMachine) {
    return {
      verdict: 'ask',
      tier: 'network',
      reason: `it ${offMachine.what}, which a checkpoint cannot undo`,
      matchedRule: offMachine.matchedRule,
    };
  }
  // A segment that runs from outside the workspace (a `cd` earlier in the
  // line) asks even when its own tokens name no path.
  if (!isInsideRoot(cwd, root, platform)) {
    if (coveredByPathRule(cwd, platform, rules)) return { verdict: 'allow', tier: 'command' };
    return {
      verdict: 'ask',
      tier: 'path',
      reason: `it runs from outside the workspace folder (${cwd}), where a checkpoint cannot undo changes`,
      matchedRule: [normalizeAbsPath(cwd, platform)],
    };
  }
  for (const token of segment.tokens.slice(1)) {
    const outside = outsidePathValue(token, cwd, root, host);
    if (!outside) continue;
    const resolved = resolveToken(outside, cwd, host);
    if (coveredByPathRule(resolved, platform, rules)) continue;
    return {
      verdict: 'ask',
      tier: 'path',
      reason: `it names a path outside the workspace folder (${outside}), where a checkpoint cannot undo changes`,
      matchedRule: [normalizeAbsPath(resolved, platform)],
    };
  }
  return { verdict: 'allow', tier: 'command' };
}

/** The decision table's verdict for one spawn. */
export function evaluateCommand(
  command: string,
  root: string,
  rules: readonly ApprovalRule[],
  host: CommandHost,
): CommandVerdict {
  const { platform } = host;
  const compact = command.trim();
  if (!compact) return { verdict: 'deny', tier: 'command', reason: 'command is required' };
  const parsed = tokenizeCommand(compact);
  if (!parsed || parsed.segments.length === 0) {
    return { verdict: 'ask', tier: 'command', reason: 'the command could not be parsed safely' };
  }
  let ask: CommandVerdict | null = null;
  // Navigation is context: each `cd` moves the folder later segments run
  // from. One run_terminal call is one fresh shell, so this never leaks
  // across calls.
  let cwd = platform === 'win32' ? path.win32.resolve(root) : path.posix.resolve(root);
  for (const segment of parsed.segments) {
    const verdict = evaluateSegment(segment, cwd, root, rules, host);
    if (verdict.verdict === 'deny') return verdict;
    if (verdict.verdict === 'ask' && ask === null) ask = verdict;
    const target = navigationTarget(segment, cwd, host);
    if (target) cwd = target;
  }
  return ask ?? { verdict: 'allow', tier: 'command' };
}

const APPROVAL_LABELS: Record<ApprovalAction, string> = {
  deny: "Don't run it",
  'allow-once': 'Run it once',
  'allow-session': 'Allow for this session',
  'allow-always': 'Always allow',
};

/**
 * The actions the prompt offers for an ask. Deny first: a host that
 * auto-answers the first option fails closed. Network asks cap at session
 * scope — "always allow" is never offered for an off-machine command. An
 * ask with no matched rule (an unparseable command) graduates nothing, so
 * it offers only deny and allow-once.
 */
export function approvalOptionsFor(verdict: CommandVerdict): ApprovalOption[] {
  if (!verdict.matchedRule) {
    return [
      { id: 'deny', label: APPROVAL_LABELS.deny },
      { id: 'allow-once', label: APPROVAL_LABELS['allow-once'] },
    ];
  }
  if (verdict.tier === 'network') {
    return [
      { id: 'deny', label: APPROVAL_LABELS.deny },
      { id: 'allow-once', label: APPROVAL_LABELS['allow-once'] },
      { id: 'allow-session', label: APPROVAL_LABELS['allow-session'] },
    ];
  }
  return (['deny', 'allow-once', 'allow-session', 'allow-always'] as const).map(
    (id) => ({ id, label: APPROVAL_LABELS[id] }),
  );
}
