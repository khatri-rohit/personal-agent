/** What a tool result becomes when it leaves the prompt: a card that names it and keeps its sha. */
import type { ChatCompletionMessageParam } from 'openai/resources/chat/completions';

import {
  builtinToolTraits,
  parseToolArgs,
  type ToolTraits,
  type TraitsOf,
} from '../tools/traits';
import { argsPreview, toolCallIndex, type ToolCallInfo } from './outcome-card';

/** Tool results smaller than this are not worth a card. */
export const MIN_EVICT_CHARS = 800;
/** Text a removed tool result starts with. */
export const CARD_PREFIX = '(evicted)';
const SKILL_CARD_PREFIX = '(skill card)';
/** Text of a repeated read or search answered with a pointer to the first one. */
export const UNCHANGED_PREFIX = '(unchanged';

/** The result is in the prompt as it was, not as a card or a pointer. */
export function isResident(content: string): boolean {
  return (
    !content.startsWith(CARD_PREFIX) &&
    !content.startsWith(SKILL_CARD_PREFIX) &&
    !content.startsWith('(stub)') &&
    !content.startsWith(UNCHANGED_PREFIX)
  );
}

/** The card of an edit: its report line stays, the hunk leaves. */
export function editCard(content: string): string {
  const header = content.split('\n\n')[0] ?? content;
  return `${header}\n(hunk evicted)`;
}

/**
 * Paths whose latest file read (a result that is a window of the file's own
 * content: its tool has `lineRange`) is still resident in full in the
 * prompt (not a card, stub or unchanged-pointer). The harness card lists
 * only these, so it never claims content the model can no longer see.
 */
export function residentReadPaths(
  messages: ChatCompletionMessageParam[],
  traitsOf: TraitsOf = builtinToolTraits,
): Set<string> {
  const calls = toolCallIndex(messages);
  const latest = new Map<string, boolean>();
  for (const message of messages) {
    if (message.role !== 'tool' || typeof message.content !== 'string')
      continue;
    const info = calls.get(message.tool_call_id);
    const traits = info ? traitsOf(info.name) : undefined;
    if (!traits?.lineRange) continue;
    const path = traits.file?.(parseToolArgs(info!.args)) ?? null;
    if (path) latest.set(path, isResident(message.content));
  }
  return new Set(
    [...latest].filter(([, resident]) => resident).map(([path]) => path),
  );
}

/** The card of a result the working set removed; `reason` says why. */
export function workingSetCard(
  removed: { info: ToolCallInfo | undefined; traits: ToolTraits | undefined },
  content: string,
  sha: string,
  reason: string,
): string {
  const name = removed.info?.name ?? 'tool';
  const args = removed.info ? ` ${argsPreview(removed.info.args)}` : '';
  const range = removed.traits?.lineRange?.(content) ?? null;
  const lines = range ? ` [${range.from}–${range.to}]` : '';
  return `${CARD_PREFIX} ${name}${args}${lines} · ${reason} · ${content.length} chars · sha256:${sha}`;
}

/**
 * The card for a result that never joined the prompt because the turn was
 * already at the window guard (flags.windowGuard). Same `(evicted)` prefix
 * as a working-set card, so every reader (`isResident`, the harness card's
 * working set, `context_shape`, the live stubbing pass) treats it as not in
 * view, and it names the sha that restores the stored text.
 */
export function windowCard(
  name: string,
  rawArgs: string | undefined,
  traits: ToolTraits | undefined,
  content: string,
  sha: string,
): string {
  const args = rawArgs ? ` ${argsPreview(rawArgs)}` : '';
  const range = traits?.lineRange?.(content) ?? null;
  const lines = range ? ` [${range.from}–${range.to}]` : '';
  return `${CARD_PREFIX} ${name}${args}${lines} · window · ${content.length} chars · sha256:${sha} (not added: the prompt was near the window; read it again in a later step, or recall the sha)`;
}

/**
 * A result the window guard may turn into a card. Not: live state or a
 * sub-agent report (`never`), a restore of stored text (the model asked
 * for that exact body), a change (its report is the receipt of an edit
 * already made), or a command (getting it back would re-run it).
 */
export function windowDeferrable(traits: ToolTraits | undefined): boolean {
  if (!traits) return true;
  if (traits.residency === 'never' || traits.restores) return false;
  return (
    traits.effect !== 'subagent' &&
    traits.effect !== 'change' &&
    traits.effect !== 'command'
  );
}
