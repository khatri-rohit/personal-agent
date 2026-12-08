import { spawn } from 'node:child_process';

import { DIFF_TRAITS } from '../traits';
import type { Tool } from '../types';
import { WORKSPACE_GLOBAL } from '../types';
import { commandEnv } from './command-env';
import { asString, truncated, workspaceRootReal } from './fs';
import { WORKSPACE_DIFF_MAX_CHARS } from './limits';
import { resolveWorkspacePath, toPosixRelative } from './path';

/** git with fixed args (no shell), cwd jailed to the workspace root. */
function runGit(
  cwd: string,
  args: string[],
  signal: AbortSignal,
): Promise<{ code: number; out: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn('git', args, {
      cwd,
      env: commandEnv(),
      windowsHide: true,
    });
    let out = '';
    const onAbort = () => child.kill();
    signal.addEventListener('abort', onAbort, { once: true });
    child.stdout.on('data', (chunk: Buffer) => {
      if (out.length < WORKSPACE_DIFF_MAX_CHARS * 2)
        out += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk: Buffer) => {
      if (out.length < WORKSPACE_DIFF_MAX_CHARS * 2)
        out += chunk.toString('utf8');
    });
    child.on('error', (error) => {
      signal.removeEventListener('abort', onAbort);
      reject(error);
    });
    child.on('close', (code) => {
      signal.removeEventListener('abort', onAbort);
      resolve({ code: code ?? 0, out });
    });
  });
}

export const diffTool: Tool = {
  definition: {
    type: 'function',
    function: {
      name: 'diff',
      description:
        'Show uncommitted changes in the open workspace: git diff against HEAD (staged + unstaged) and untracked files. Read-only.',
      parameters: {
        type: 'object',
        properties: {
          path: {
            type: 'string',
            description:
              'Optional file or folder (relative) to limit the diff.',
          },
        },
        additionalProperties: false,
      },
    },
  },
  guidance: {
    whenToUse: [
      'You need to see what changed in the working tree (review, final summary).',
    ],
    whenNotToUse: ['To read a file — use read_file.'],
    usage: ['Output is capped; pass path to narrow a large diff.'],
  },
  availability: WORKSPACE_GLOBAL,
  traits: DIFF_TRAITS,
  risk: 'read',
  stage: 'read',
  execute: async (args, ctx) => {
    const root = await workspaceRootReal(ctx.workspaceRoot);
    if (!root) return 'No workspace is bound to this run';
    let target = '.';
    const requested = asString(args.path).trim();
    if (requested) {
      const resolved = await resolveWorkspacePath(ctx.workspaceRoot, requested);
      if (!resolved.ok) return resolved.error;
      target = toPosixRelative(root, resolved.abs) || '.';
    }
    try {
      const hasHead =
        (
          await runGit(
            root,
            ['rev-parse', '--verify', '--quiet', 'HEAD'],
            ctx.signal,
          )
        ).code === 0;
      const diffOf = async (extra: string[]) => {
        if (hasHead)
          return runGit(
            root,
            ['diff', 'HEAD', '--no-color', ...extra, '--', target],
            ctx.signal,
          );
        const staged = await runGit(
          root,
          ['diff', '--cached', '--no-color', ...extra, '--', target],
          ctx.signal,
        );
        if (staged.code !== 0) return staged;
        const unstaged = await runGit(
          root,
          ['diff', '--no-color', ...extra, '--', target],
          ctx.signal,
        );
        return {
          ...unstaged,
          out: [staged.out.trim(), unstaged.out.trim()]
            .filter(Boolean)
            .join('\n'),
        };
      };
      const stat = await diffOf(['--stat']);
      if (stat.code !== 0)
        return `git diff failed: ${stat.out.trim() || `exit ${stat.code}`}`;
      const body = await diffOf([]);
      const untracked = await runGit(
        root,
        ['ls-files', '--others', '--exclude-standard', '--', target],
        ctx.signal,
      );
      const parts = [
        stat.out.trim() || '(no tracked changes)',
        untracked.out.trim() ? `Untracked files:\n${untracked.out.trim()}` : '',
        body.out.trim(),
      ].filter(Boolean);
      return truncated(parts.join('\n\n'), WORKSPACE_DIFF_MAX_CHARS, 'diff');
    } catch (error) {
      return `git diff failed: ${error instanceof Error ? error.message : String(error)}`;
    }
  },
};
