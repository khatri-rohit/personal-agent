/**
 * Pure spawn policy for run_terminal: allow, ask or deny, from what each
 * command of the line does. Deny wins. Every reason to ask is kept, so the
 * user sees them all; a line that cannot be read fails safe to ask. `cd`
 * only moves the folder the next commands run in.
 *
 * It stops mistakes, not an attacker: a script can still do what a command
 * may not (SECURITY.md, "There is no sandbox").
 */

import path from 'node:path';

import type {
  ApprovalAction,
  ApprovalAsk,
  ApprovalGrant,
  ApprovalOption,
  ApprovalRule,
} from '@agent/agent-models';

import { askFor } from './command-asks';
import { isSink, pathWords, programOf, readsAFile, type Program } from './command-program';
import { tokenizeCommand, type CommandSegment } from './command-tokenizer';
import { isProtectedFile } from './path';
import type { TerminalShell } from './shell';

export type CommandHost = {
  platform: NodeJS.Platform;
  shell: TerminalShell['kind'];
  /** The system's folder for temporary files, which every command may use. */
  temp: string;
};

export type CommandVerdict =
  | { verdict: 'allow' }
  | { verdict: 'deny'; reason: string }
  | { verdict: 'ask'; asks: ApprovalAsk[] };

const DENIED_PATTERNS: { pattern: RegExp; reason: string }[] = [
  { pattern: /\brm\s+-[a-zA-Z]*f[a-zA-Z]*\s+\/(\s|$)/i, reason: 'refuses rm -rf /' },
  { pattern: /\brm\s+-[a-zA-Z]*r[a-zA-Z]*f[a-zA-Z]*\s+\/(\s|$)/i, reason: 'refuses rm -rf /' },
  { pattern: /\bmkfs(\.| )/i, reason: 'refuses mkfs' },
  { pattern: /\bformat\s+[a-z]:/i, reason: 'refuses disk format' },
  {
    pattern: /\bdd\s+.*\bof\s*=\s*\/dev\//i,
    reason: 'refuses dd to a device',
  },

  {
    pattern: /\bGet-Content\b/i,
    reason: 'use read_file instead of Get-Content',
  },
  {
    pattern: /^type\s+\S+/i,
    reason: 'use read_file instead of type',
  },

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

const CREDENTIAL_PATH = /(^|[\\/])\.ssh([\\/]|$)/i;
const HARNESS_SECRETS = /(^|[\\/])personal-assistant[\\/](api-token|credentials\.json)$/i;
const AWS_CREDENTIALS = /(^|[\\/])\.aws[\\/]credentials([\\/]|$)/i;

const FETCHES = /\b(curl|wget|invoke-webrequest|invoke-restmethod)\b/i;
const LOCAL_ADDRESS = /^(https?:\/\/)?(localhost|127\.0\.0\.1|\[::1\])(:\d+)?([/?#]|$)/i;

/** `curl -s localhost:3000/health`: every address is this computer. */
function fetchesLocally({ name, args }: Program): boolean {
  if (!FETCHES.test(name)) return false;
  const addresses = args.filter(
    (word, i) =>
      /^https?:|^localhost/i.test(word) ||
      (!word.startsWith('-') && !args[i - 1]?.startsWith('-')),
  );
  return addresses.length > 0 && addresses.every((word) => LOCAL_ADDRESS.test(word));
}

const HOME_LIKE =
  /^(~([\\/]|$)|%(USERPROFILE|HOMEDRIVE|HOMEPATH|APPDATA|LOCALAPPDATA|TEMP|TMP|PROGRAMDATA|PROGRAMFILES[^%]*|WINDIR|SYSTEMROOT|PUBLIC|ONEDRIVE)%|\$\{?(HOME|TMPDIR)\b|\$env:(USERPROFILE|APPDATA|LOCALAPPDATA|TEMP|TMP|HOME))/i;

function isInsideRoot(resolved: string, root: string, platform: NodeJS.Platform): boolean {
  const base = platform === 'win32' ? path.win32.resolve(root) : path.posix.resolve(root);
  return platform === 'win32'
    ? resolved.toLowerCase() === base.toLowerCase() || resolved.toLowerCase().startsWith(`${base.toLowerCase()}\\`)
    : resolved === base || resolved.startsWith(`${base}/`);
}

function resolveToken(token: string, cwd: string, host: CommandHost): string {
  if (host.platform !== 'win32') return path.posix.resolve(cwd, token);
  if (host.shell === 'bash') {
    const drive = /^\/([a-zA-Z])(?:\/(.*))?$/.exec(token);
    if (drive) return path.win32.resolve(`${drive[1]!.toUpperCase()}:\\`, drive[2] ?? '');
    if (token.startsWith('/') && !token.startsWith('//')) return token;
  }
  return path.win32.resolve(cwd, token);
}

function isAbsoluteToken(value: string, host: CommandHost): boolean {
  if (host.platform !== 'win32') return value.startsWith('/');
  if (/^[a-zA-Z]:[\\/]/.test(value) || value.startsWith('\\\\')) return true;
  if (!value.startsWith('/')) return false;
  return host.shell === 'bash' || !/^\/[\w?-]+$/.test(value);
}

const TEMP_NAME = /^(\/tmp|\$\{?(TMPDIR|TEMP|TMP)\}?|%(TEMP|TMP)%|\$env:(TEMP|TMP))([\\/]|$)/i;
const CLIMBS = /(^|[\\/])\.\.([\\/]|$)/;

function isTemporary(value: string, host: CommandHost): boolean {
  if (CLIMBS.test(value)) return false;
  return (
    TEMP_NAME.test(value) ||
    (isAbsoluteToken(value, host) &&
      isInsideRoot(resolveToken(value, host.temp, host), host.temp, host.platform))
  );
}

/** `//F`: how Git Bash passes the switch `/F` to a Windows program. */
const WINDOWS_SWITCH = /^\/\/[a-z?][\w:-]*$/i;

function outsidePathValue(token: string, cwd: string, root: string, host: CommandHost): string | null {
  if (host.platform === 'win32' && WINDOWS_SWITCH.test(token)) return null;
  const value = token.includes('=') ? token.slice(token.lastIndexOf('=') + 1) : token;
  if (!value || isSink(value) || isTemporary(value, host)) return null;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(value)) return null;
  if (HOME_LIKE.test(value)) return value;
  if (!isAbsoluteToken(value, host) && !CLIMBS.test(value)) return null;
  return isInsideRoot(resolveToken(value, cwd, host), root, host.platform) ? null : value;
}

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

function navigationTarget(segment: CommandSegment, cwd: string, host: CommandHost): string | null {
  if (!isNavigation(segment)) return null;
  const first = segment.tokens[0]!.toLowerCase();

  if (first === 'cd..' || first === 'chdir..') return resolveToken('..', cwd, host);
  if (first === 'cd\\' || first === 'cd/') {
    return host.platform === 'win32' ? path.win32.resolve(cwd, '\\') : '/';
  }

  const target = segment.tokens.slice(1).find((token) => !token.startsWith('-'));
  if (!target) return null;
  if (HOME_LIKE.test(target) || /%[^%]*%/.test(target) || /\$\{?\w/.test(target)) return target;
  return resolveToken(target, cwd, host);
}

function normalizeAbsPath(value: string, platform: NodeJS.Platform): string {
  const fwd = value.replace(/\\/g, '/');
  return (platform === 'win32' ? fwd.toLowerCase() : fwd).replace(/\/+$/, '');
}

/** A drive, the file system root or a user's folder: too wide to allow at once. */
const TOO_WIDE = /^([a-z]:)?(\/(users|home)(\/[^/]+)?)?$|(^|\/)(~|\$\{?home\}?|%userprofile%)$/i;

function askPath(resolved: string, reason: string, platform: NodeJS.Platform): ApprovalAsk {
  const pathPrefix = normalizeAbsPath(resolved, platform);
  return TOO_WIDE.test(pathPrefix)
    ? { reason }
    : { reason, grant: { kind: 'path', pathPrefix } };
}

function isGranted(grant: ApprovalGrant, rule: ApprovalRule): boolean {
  if (rule.kind === 'command' && grant.kind === 'command') {
    return rule.tokens.every(
      (token, i) => token.toLowerCase() === grant.tokens[i]?.toLowerCase(),
    );
  }
  return (
    rule.kind === 'path' &&
    grant.kind === 'path' &&
    `${grant.pathPrefix}/`.startsWith(`${rule.pathPrefix}/`)
  );
}

function denyReason(
  { tokens, redirects }: CommandSegment,
  program: Program,
  cwd: string,
  host: CommandHost,
): string | null {
  const { name, args } = program;
  if (readsAFile(program, redirects)) {
    return 'use read_file / grep / glob instead of shell readers';
  }
  const text = [name, ...args].join(' ');
  const pattern = DENIED_PATTERNS.find((each) => each.pattern.test(text));
  if (pattern) return pattern.reason;
  const files = redirects.map(({ target }) => target);
  const writes = redirects.some(
    ({ op, target }) => op.startsWith('>') && !isSink(target) && !isTemporary(target, host),
  );
  if (writes && /^(cat|tee)$/.test(name)) return `writes go through edit_file, not ${name}`;
  if (FETCHES.test(text) && !fetchesLocally(program)) {
    return 'refuses outbound HTTP from the shell; use web_fetch / web_search';
  }
  const deniedCommand = DENIED_COMMANDS.get(name);
  if (deniedCommand) return deniedCommand;

  const script = redirects.flatMap(({ body }) => body?.split(/[\s'"`(),;]+/) ?? []);
  for (const word of [...tokens, ...files, ...script]) {
    if (HARNESS_SECRETS.test(word) || isProtectedFile(resolveToken(word, cwd, host))) {
      return "refuses this harness's own secrets";
    }
    if (CREDENTIAL_PATH.test(word) || AWS_CREDENTIALS.test(word)) {
      return 'refuses credential paths (.ssh, .aws/credentials)';
    }
  }
  return null;
}

/** Why the line is refused, or every reason to ask. */
function judge(
  line: string,
  start: string,
  root: string,
  host: CommandHost,
): { deny: string } | { asks: ApprovalAsk[] } {
  const parsed = tokenizeCommand(line);
  if (!parsed) return { asks: [{ reason: 'the harness cannot read it safely' }] };
  const { platform } = host;
  const asks: ApprovalAsk[] = [];
  let cwd = start;
  for (const segment of parsed.segments) {
    const program = programOf(segment);
    const deny = denyReason(segment, program, cwd, host);
    if (deny) return { deny };
    if (isNavigation(segment)) {
      cwd = navigationTarget(segment, cwd, host) ?? cwd;
      continue;
    }
    // `bash <<EOF` runs the text as commands.
    for (const { body } of /^(ba|z|da)?sh$/.test(program.name) ? segment.redirects : []) {
      if (!body) continue;
      const inner = judge(body, cwd, root, host);
      if ('deny' in inner) return inner;
      asks.push(...inner.asks);
    }
    const ask = askFor(program);
    if (ask) asks.push(ask);

    if (!isInsideRoot(cwd, root, platform) && !isTemporary(cwd, host)) {
      asks.push(askPath(cwd, `it runs outside the workspace folder, in ${cwd}`, platform));
      continue;
    }
    const targets = segment.redirects.filter(({ op }) => !op.startsWith('<<'));
    for (const word of [...pathWords(program), ...targets.map(({ target }) => target)]) {
      const outside = outsidePathValue(word, cwd, root, host);
      if (!outside) continue;
      const reason = `it uses a path outside the workspace folder: ${outside}`;
      asks.push(askPath(resolveToken(outside, cwd, host), reason, platform));
    }
  }
  return { asks };
}

/** The verdict on one command line. */
export function evaluateCommand(
  command: string,
  root: string,
  rules: readonly ApprovalRule[],
  host: CommandHost,
): CommandVerdict {
  const line = command.trim();
  if (!line) return { verdict: 'deny', reason: 'command is required' };
  const cwd = host.platform === 'win32' ? path.win32.resolve(root) : path.posix.resolve(root);
  const judged = judge(line, cwd, root, host);
  if ('deny' in judged) return { verdict: 'deny', reason: judged.deny };
  const open = new Map(
    judged.asks
      .filter(({ grant }) => !grant || !rules.some((rule) => isGranted(grant, rule)))
      .map((ask) => [ask.reason, ask]),
  );
  return open.size > 0 ? { verdict: 'ask', asks: [...open.values()] } : { verdict: 'allow' };
}

const APPROVAL_LABELS: Record<ApprovalAction, string> = {
  deny: "Don't run it",
  'allow-once': 'Run it once',
  'allow-session': 'Allow for this session',
  'allow-always': 'Always allow',
};

/**
 * The buttons for an ask. A session remembers it only when every reason says
 * what to remember. "Always" is for folders, never for what leaves this computer.
 */
export function approvalOptionsFor(asks: readonly ApprovalAsk[]): ApprovalOption[] {
  const actions: ApprovalAction[] = ['deny', 'allow-once'];
  if (asks.every(({ grant }) => grant)) actions.push('allow-session');
  if (asks.every(({ grant }) => grant?.kind === 'path')) actions.push('allow-always');
  return actions.map((id) => ({ id, label: APPROVAL_LABELS[id] }));
}
