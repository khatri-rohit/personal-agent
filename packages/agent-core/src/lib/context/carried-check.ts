/** What earlier runs of the thread left unproven in the workspace, read off the ledger. */
import type { CarriedCheck, LedgerEnvelope } from '@agent/agent-models';

import {
  builtinToolTraits,
  parseToolArgs,
  type ToolArgs,
  type TraitsOf,
} from '../tools/traits';

const EXIT_LINE = /^exit (\d+)$/;

/** The exit code of a command that ran to its end; null for any other result. */
function exitCodeOf(result: string): number | null {
  const match = EXIT_LINE.exec(result.split('\n', 2)[1]?.trim() ?? '');
  return match ? Number(match[1]) : null;
}

/**
 * Replays the edits and checks of the ledger in the order they ended. An edit
 * counts when it was applied, or when nobody saw how it ended (its row says
 * `unknown`, or the process stopped before there was one). A check settles
 * every edit before it. Null when nothing is open.
 */
export function carriedCheck(
  envelopes: readonly LedgerEnvelope[],
  traitsOf: TraitsOf = builtinToolTraits,
): CarriedCheck | null {
  const files = new Set<string>();
  let failed: CarriedCheck | null = null;
  let edited = false;
  const open = new Map<string, { name: string; args: ToolArgs }>();

  const noteEdit = (args: ToolArgs, name: string) => {
    edited = true;
    failed = null;
    const file = traitsOf(name)?.file?.(args);
    if (file) files.add(file);
  };
  // A step's results end before the next message: a call still open has none.
  const closeStep = () => {
    for (const { name, args } of open.values())
      if (traitsOf(name)?.effect === 'change') noteEdit(args, name);
    open.clear();
  };

  for (const { record, toolOutcome } of envelopes) {
    if (record.role !== 'tool') {
      closeStep();
      if (record.role !== 'assistant') continue;
      for (const call of record.tool_calls ?? [])
        open.set(call.id, {
          name: call.function.name,
          args: parseToolArgs(call.function.arguments),
        });
      continue;
    }
    const call = open.get(record.tool_call_id);
    if (!call) continue;
    open.delete(record.tool_call_id);
    const traits = traitsOf(call.name);
    if (traits?.effect === 'change') {
      if (toolOutcome === 'ok' || toolOutcome === 'unknown')
        noteEdit(call.args, call.name);
      continue;
    }
    if (traits?.effect !== 'command' || !traits.isCheck?.(call.args)) continue;
    const exitCode = exitCodeOf(record.content);
    if (exitCode === null) continue;
    failed =
      exitCode !== 0 && edited
        ? {
            state: 'failed',
            check: {
              command: traits.repeatKey?.(call.args) ?? '',
              exitCode,
              iteration: 0,
              afterEdit: true,
              check: true,
            },
          }
        : null;
    if (exitCode === 0) edited = false;
    files.clear();
  }
  closeStep();
  if (failed) return failed;
  return files.size > 0 ? { state: 'unchecked', files: [...files] } : null;
}
