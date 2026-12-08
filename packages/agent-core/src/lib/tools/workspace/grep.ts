import { readFile } from 'node:fs/promises';

import { SEARCH_TRAITS } from '../traits';
import type { Tool } from '../types';
import { WORKSPACE_GLOBAL } from '../types';
import { asString, listWorkspaceFiles, workspaceRootReal } from './fs';
import {
  WORKSPACE_GREP_LINE_MAX_CHARS,
  WORKSPACE_GREP_MAX_CHARS,
  WORKSPACE_GREP_MAX_CONTEXT,
  WORKSPACE_GREP_MAX_MATCHES,
  WORKSPACE_WALK_MAX_FILES,
} from './limits';
import { globMatch, toPosixRelative } from './path';

export const grepTool: Tool = {
  definition: {
    type: 'function',
    function: {
      name: 'grep',
      description:
        'Search file contents in the open workspace. Returns path:line:text matches.',
      parameters: {
        type: 'object',
        properties: {
          pattern: {
            type: 'string',
            description: 'Literal or regex (JavaScript) to find.',
          },
          glob: {
            type: 'string',
            description: 'Optional file glob to limit the search.',
          },
          context: {
            type: 'integer',
            description: `Lines of surrounding context per match (0–${WORKSPACE_GREP_MAX_CONTEXT}). Default 0.`,
          },
        },
        required: ['pattern'],
        additionalProperties: false,
      },
    },
  },
  guidance: {
    whenToUse: [
      'You need to find a symbol, error string, or unique span before editing.',
    ],
    whenNotToUse: ['The exact file path and contents are already in context.'],
    usage: [
      'Use a specific pattern. Optionally pass glob to skip unrelated files.',
      'Pass context (e.g. 3) to see the lines around each match; often that replaces a follow-up read_file.',
      'Matches print as path:line:text, context lines as path-line-text, groups split by --.',
      'Then read_file the hits you need. Do not edit a path you have not seen.',
    ],
  },
  availability: WORKSPACE_GLOBAL,
  traits: SEARCH_TRAITS,
  risk: 'read',
  stage: 'read',
  execute: async (args, ctx) => {
    const root = await workspaceRootReal(ctx.workspaceRoot);
    if (!root) return 'No workspace is bound to this run';
    const pattern = asString(args.pattern);
    if (!pattern) return 'pattern is required';
    let regex: RegExp;
    try {
      regex = new RegExp(pattern);
    } catch {
      return `Invalid pattern: ${pattern}`;
    }
    const fileGlob = asString(args.glob).trim();
    const askedContext =
      typeof args.context === 'number' && Number.isFinite(args.context)
        ? Math.max(0, Math.floor(args.context))
        : 0;
    const context = Math.min(WORKSPACE_GREP_MAX_CONTEXT, askedContext);
    // Say so when the window was narrowed, so the model does not ask again
    // with a larger number.
    const contextNote =
      askedContext > context
        ? `\n(context capped at ${WORKSPACE_GREP_MAX_CONTEXT} lines; use read_file with offset for a wider window)`
        : '';
    const files = await listWorkspaceFiles(root, ctx.signal);
    // A walk that stopped early searched only part of the workspace: say so,
    // above all on "no matches", which would otherwise read as an absence.
    const walkNote =
      files.length >= WORKSPACE_WALK_MAX_FILES
        ? `\n(searched only the first ${WORKSPACE_WALK_MAX_FILES} files of the workspace; narrow with glob to search the rest before concluding something is absent)`
        : '';
    const note = `${contextNote}${walkNote}`;
    const rows: string[] = [];
    let matches = 0;
    let chars = 0;
    const clipLine = (text: string) =>
      text.length > WORKSPACE_GREP_LINE_MAX_CHARS
        ? `${text.slice(0, WORKSPACE_GREP_LINE_MAX_CHARS)}…`
        : text;
    const push = (row: string): boolean => {
      rows.push(row);
      chars += row.length + 1;
      return chars >= WORKSPACE_GREP_MAX_CHARS;
    };
    const truncated = () =>
      `${rows.join('\n')}\n(grep truncated at ${WORKSPACE_GREP_MAX_MATCHES} matches / ${WORKSPACE_GREP_MAX_CHARS} chars)${note}`;
    for (const abs of files) {
      if (ctx.signal.aborted) return 'Run cancelled';
      const rel = toPosixRelative(root, abs);
      if (fileGlob && !globMatch(rel, fileGlob)) continue;
      let text: string;
      try {
        text = await readFile(abs, 'utf8');
      } catch {
        continue;
      }
      if (text.includes('\0')) continue;
      const lines = text.split('\n');
      // Last line index already printed in this file, so overlapping
      // context windows print each line once (rg -C style).
      let printedThrough = -1;
      for (let i = 0; i < lines.length; i++) {
        if (!regex.test(lines[i])) continue;
        const from = Math.max(0, i - context, printedThrough + 1);
        const to = Math.min(lines.length - 1, i + context);
        if (context > 0 && rows.length > 0 && from > printedThrough + 1) {
          if (push('--')) return truncated();
        }
        for (let j = from; j <= to; j++) {
          const sep = j === i || regex.test(lines[j]) ? ':' : '-';
          if (push(`${rel}${sep}${j + 1}${sep}${clipLine(lines[j])}`))
            return truncated();
        }
        printedThrough = Math.max(printedThrough, to);
        matches += 1;
        if (matches >= WORKSPACE_GREP_MAX_MATCHES) return truncated();
      }
    }
    return rows.length > 0
      ? `${rows.join('\n')}${note}`
      : `(no matches for ${pattern})${walkNote}`;
  },
};
