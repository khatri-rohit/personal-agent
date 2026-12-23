/**
 * The commands that ask first, in any folder: they change something outside
 * this computer, or something no checkpoint brings back.
 */
import type { ApprovalAsk, ApprovalGrant } from '@agent/agent-models';

import type { Program } from './command-program';

const allowing = (...tokens: string[]): ApprovalGrant => ({ kind: 'command', tokens });

const OPTION_WITH_VALUE = /^(-C|-c|--git-dir|--work-tree|-R|--repo)$/;

/** The words after the program's own options: `git -C x stash push` → stash, push. */
function subcommand(args: string[]): string[] {
  let i = 0;
  while (args[i]?.startsWith('-')) i += OPTION_WITH_VALUE.test(args[i] ?? '') ? 2 : 1;
  return args.slice(i);
}

function askGit(args: string[]): ApprovalAsk | null {
  const [verb = '', ...rest] = subcommand(args);
  const has = (option: RegExp) => rest.some((word) => option.test(word));
  switch (verb.toLowerCase()) {
    case 'push':
      return has(/^(--(force|delete|mirror)|-[a-z]*[fd]|\+|:)/)
        ? { reason: 'it overwrites or deletes a branch on a remote repository' }
        : { reason: 'it pushes to a remote repository', grant: allowing('git', 'push') };
    case 'send-email':
      return { reason: 'it sends email', grant: allowing('git', 'send-email') };
    case 'clean':
      return has(/^(-[a-z]*n|--dry-run)/)
        ? null
        : { reason: 'it deletes files that Git does not track' };
    case 'reset':
      return has(/^--hard$/) ? { reason: 'it throws away local changes' } : null;
    case 'branch':
      return has(/^-[a-z]*D/)
        ? { reason: 'it deletes a branch that may not be merged' }
        : null;
    case 'stash':
      return /^(drop|clear)$/.test(rest[0] ?? '')
        ? { reason: 'it deletes stashed changes' }
        : null;
    default:
      return null;
  }
}

/** `gh api` reads unless it names another method or sends fields. */
function apiReads(words: string[]): boolean {
  const method = /(?:^| )(?:-X|--method)[ =]?(\w+)/.exec(words.join(' '))?.[1];
  if (words.includes('graphql')) return false;
  return method
    ? method.toUpperCase() === 'GET'
    : !words.some((word) => /^(-f|-F|--field|--raw-field|--input)/.test(word));
}

function askGh(args: string[]): ApprovalAsk | null {
  const [topic = '', verb = '', ...rest] = subcommand(args);
  const reads =
    topic === 'api'
      ? apiReads([verb, ...rest])
      : topic === 'search' ||
        (topic !== 'auth' && /^(view|list|status|diff|checks)$/.test(verb));
  if (reads) return null;
  return topic === 'api'
    ? { reason: 'it changes something on GitHub with your account (gh api)' }
    : {
        reason: `it changes something on GitHub with your account (gh ${topic} ${verb})`,
        grant: allowing('gh', topic, verb),
      };
}

const OFF_MACHINE: { pattern: RegExp; triggers?: string[]; what: string }[] = [
  {
    pattern: /^(npm|pnpm|yarn|bun|npx|cargo|dotnet|nuget|poetry|twine|gem|vsce|ovsx|flit|hatch|uv)\b.*\b(publish|upload|push)\b/i,
    triggers: ['publish', 'upload', 'push'],
    what: 'publishes a package',
  },
  { pattern: /^docker\b.*\bpush\b/i, triggers: ['push'], what: 'pushes an image to a registry' },
  { pattern: /^(ssh|scp|sftp|rsync|ftp)\b/i, what: 'connects to another machine' },
  { pattern: /^(iwr|irm)\b/i, what: 'sends a web request' },
];

function tokensThroughTrigger(tokens: string[], triggers: string[]): string[] {
  const index = tokens.findIndex((token) => {
    const lower = token.toLowerCase();
    return triggers.some((trigger) => lower === trigger || lower.endsWith(`-${trigger}`));
  });
  return index < 0 ? tokens : tokens.slice(0, index + 1);
}

const ENV_FILE = /(^|[\\/])\.env(\.(?!example$)[^\\/]*)?$/i;

export function askFor({ name, args }: Program): ApprovalAsk | null {
  if (name === 'git') return askGit(args);
  if (name === 'gh') return askGh(args);
  if (/^(kill|pkill|killall|taskkill|stop-process)$/.test(name)) {
    return { reason: 'it stops a running program' };
  }
  if (/^(rm|del|remove-item)$/.test(name) && args.some((word) => ENV_FILE.test(word))) {
    return { reason: 'it deletes a settings file that undo cannot bring back' };
  }
  const tokens = [name, ...args];
  const rule = OFF_MACHINE.find(({ pattern }) => pattern.test(tokens.join(' ')));
  if (!rule) return null;
  return {
    reason: `it ${rule.what}`,
    grant: allowing(...(rule.triggers ? tokensThroughTrigger(tokens, rule.triggers) : [name])),
  };
}
