import { SEARCH_TRAITS } from '../traits';
import type { Tool } from '../types';
import { WORKSPACE_GLOBAL } from '../types';
import { asString, listWorkspaceFiles, workspaceRootReal } from './fs';
import {
  WORKSPACE_GLOB_MAX_RESULTS,
  WORKSPACE_WALK_MAX_FILES,
} from './limits';
import { globMatch, toPosixRelative } from './path';

export const globTool: Tool = {
  definition: {
    type: 'function',
    function: {
      name: 'glob',
      description:
        'Find files in the open workspace folder by glob pattern (e.g. **/*.ts). Returns relative paths.',
      parameters: {
        type: 'object',
        properties: {
          pattern: {
            type: 'string',
            description: 'Glob relative to the workspace root. Default **/*',
          },
        },
        additionalProperties: false,
      },
    },
  },
  guidance: {
    whenToUse: [
      'You need to locate files in the open project before reading or editing them.',
    ],
    whenNotToUse: [
      'You already know the exact relative path — use read_file or grep.',
    ],
    usage: [
      'Pass a glob like **/*.ts or src/**/*.tsx.',
      'Build a working set of paths, then read_file those files before edit_file.',
      'Results are relative to the workspace root and capped.',
    ],
  },
  availability: WORKSPACE_GLOBAL,
  traits: SEARCH_TRAITS,
  risk: 'read',
  stage: 'read',
  execute: async (args, ctx) => {
    const root = await workspaceRootReal(ctx.workspaceRoot);
    if (!root) return 'No workspace is bound to this run';
    const pattern = asString(args.pattern).trim() || '**/*';
    const files = await listWorkspaceFiles(root, ctx.signal);
    const matches: string[] = [];
    for (const abs of files) {
      const rel = toPosixRelative(root, abs);
      if (!globMatch(rel, pattern)) continue;
      matches.push(rel);
      if (matches.length >= WORKSPACE_GLOB_MAX_RESULTS) break;
    }
    // An incomplete walk must show on "no files matched" too, or it reads as an absence.
    const extra =
      files.length >= WORKSPACE_WALK_MAX_FILES
        ? `\n(walk stopped at ${WORKSPACE_WALK_MAX_FILES} files; narrow the pattern to a folder to search the rest)`
        : '';
    if (matches.length === 0) return `(no files matched ${pattern})${extra}`;
    return `${matches.join('\n')}${extra}`;
  },
};
