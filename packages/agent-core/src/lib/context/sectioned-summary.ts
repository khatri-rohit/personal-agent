import type { ChatCompletionMessageParam } from 'openai/resources/chat/completions';
import type { LedgerEnvelope, Snapshot, ToolOutcome } from '@agent/agent-models';

import type { TraitsOf } from '../tools/traits';
import { changedFiles, evidenceLog, toolFactsFromEnvelopes, toolFactsFromMessages } from './situation';

/**
 * Sectioned summary for compaction: one bounded model call over the
 * compacted turns — between runs (the host makes the call over ledger
 * envelopes) or mid-run at the hard cap (the loop makes it over the run's
 * own steps). Pure here; the caller falls back to the extractive snapshot
 * (between runs) or the extractive recap (mid-run) when the call fails,
 * times out, or the reply is not in shape. Tool results are not sent (only
 * user/assistant text and the harness evidence log), so fetched pages
 * cannot steer the summary.
 *
 * Facts first: both calls get the evidence log (edits, commands and exit
 * codes, failed calls) the harness recorded, and the accepted summary
 * carries a deterministic line naming every file the span changed, so what
 * the agent did never depends on what the model chose to mention.
 */

export const SUMMARY_SECTIONS = [
  'Goal',
  'Constraints and preferences',
  'Progress',
  'Decisions',
  'Relevant files',
  'Next steps',
  'Critical context',
] as const;

const TURN_MAX_CHARS = 1_200;
const TRANSCRIPT_MAX_CHARS = 40_000;
/** Share of the transcript budget for the newest turns in full; older turns get the rest as short lines. */
const TRANSCRIPT_NEWEST_SHARE = 2 / 3;
/** An older turn's line when the newest turns took their share. */
const OLDER_TURN_MAX_CHARS = 200;
const SUMMARY_MAX_CHARS = 8_000;
/** Evidence lines the summary call gets (the per-send situation log keeps its own, smaller cap). */
const SUMMARY_EVIDENCE_MAX_LINES = 40;
/** Changed files the summary header names before it says how many more. */
const CHANGED_FILES_MAX = 40;

const INSTRUCTION = [
  'You compress the earlier part of a conversation between a user and an AI agent into a summary the agent will rely on in later turns.',
  `Write exactly these sections as markdown headings, in this order: ${SUMMARY_SECTIONS.map((name) => `## ${name}`).join(', ')}.`,
  'Use only what the transcript states. Write "none" under a section with nothing to say.',
  "Quote the user's constraints and preferences word for word.",
  'Prefer the newest information when turns disagree, and say what changed.',
  'Under 600 words. No preamble.',
].join('\n');

function clip(text: string, max: number): string {
  const flat = text.trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

function turnText(envelope: LedgerEnvelope): string | null {
  const { record } = envelope;
  if (record.role === 'user') return `User: ${clip(record.content, TURN_MAX_CHARS)}`;
  if (record.role === 'assistant' && record.content) {
    return `Assistant: ${clip(record.content, TURN_MAX_CHARS)}`;
  }
  return null;
}

/**
 * The transcript within its budget: all of it when it fits. Otherwise the
 * first turn (the task), the newest turns in full within two thirds of the
 * budget, then the older middle turns as short lines in what is left; only
 * what still does not fit is counted as omitted. Dropping the middle
 * outright lost most of a long span.
 */
function fitTranscript(lines: string[]): string {
  const total = lines.reduce((sum, line) => sum + line.length + 2, 0);
  if (total <= TRANSCRIPT_MAX_CHARS) return lines.join('\n\n');
  const first = lines[0] ?? '';
  let used = first.length;
  const newest: string[] = [];
  let i = lines.length - 1;
  for (; i > 0; i--) {
    const line = lines[i] ?? '';
    if (used + line.length + 2 > TRANSCRIPT_MAX_CHARS * TRANSCRIPT_NEWEST_SHARE) break;
    newest.unshift(line);
    used += line.length + 2;
  }
  const older: string[] = [];
  for (; i > 0; i--) {
    const line = clip(lines[i] ?? '', OLDER_TURN_MAX_CHARS);
    if (used + line.length + 2 > TRANSCRIPT_MAX_CHARS) break;
    older.unshift(line);
    used += line.length + 2;
  }
  // Lines 1..i did not fit.
  return [first, ...(i > 0 ? [`(${i} turns omitted)`] : []), ...older, ...newest].join('\n\n');
}

/** Files the compacted ledger turns (through `throughSeq`) changed, for the summary header. */
export function changedFilesThrough(envelopes: LedgerEnvelope[], throughSeq: number): string[] {
  return changedFiles(toolFactsFromEnvelopes(envelopes.filter((envelope) => envelope.seq <= throughSeq)));
}

/**
 * Files this run's steps from `start` changed, for the mid-run summary
 * header and the files put back (`traitsOf`: the run's own; `outcomeOf`:
 * what the run's record stored for each call).
 */
export function changedFilesFrom(
  messages: readonly ChatCompletionMessageParam[],
  start: number,
  traitsOf?: TraitsOf,
  outcomeOf?: (toolCallId: string) => ToolOutcome | undefined,
): string[] {
  return changedFiles(toolFactsFromMessages(messages, start, outcomeOf), traitsOf);
}

/** The header line naming the changed files; empty when nothing changed. */
function changedLine(changed: readonly string[]): string {
  if (changed.length === 0) return '';
  const shown = changed.slice(-CHANGED_FILES_MAX);
  const more = changed.length - shown.length;
  return `\nFiles changed in these turns (recorded by the harness, newest last): ${shown.join(', ')}${more > 0 ? `, and ${more} earlier` : ''}.`;
}

export function buildSummaryMessages(input: {
  envelopes: LedgerEnvelope[];
  throughSeq: number;
  previous: Snapshot | null;
}): ChatCompletionMessageParam[] {
  const compacted = input.envelopes.filter((envelope) => envelope.seq <= input.throughSeq);
  const transcript = fitTranscript(
    compacted.map(turnText).filter((line): line is string => line !== null),
  );
  const evidence = evidenceLog(toolFactsFromEnvelopes(compacted), { maxLines: SUMMARY_EVIDENCE_MAX_LINES });
  const parts = [
    ...(input.previous?.summary
      ? [`Earlier summary (update it; keep what still holds):\n${input.previous.summary}`]
      : []),
    `Transcript:\n${transcript}`,
    ...(evidence ? [evidence] : []),
  ];
  return [
    { role: 'system', content: INSTRUCTION },
    { role: 'user', content: parts.join('\n\n') },
  ];
}

/** Sections the reply is missing; more than one means it did not follow the shape. */
function missingSections(text: string): number {
  return SUMMARY_SECTIONS.filter(
    (name) => !new RegExp(`^##\\s+${name}\\s*$`, 'im').test(text),
  ).length;
}

/**
 * The model's reply as a snapshot summary, or null when it is not in shape
 * (missing sections). The header marks it as model-written: the agent is
 * told to check file contents instead of trusting it as a record. Below
 * it, `changed` (`changedFilesThrough`) names every file the turns changed:
 * a fact, ahead of the clip, so it survives whatever the model wrote.
 */
export function acceptSectionedSummary(
  reply: string,
  throughSeq: number,
  changed: readonly string[] = [],
): string | null {
  const text = reply.trim();
  // Tolerate one dropped section; more means the model did not follow the shape.
  if (missingSections(text) > 1) return null;
  const header = `(Model-written summary of turns through ledger seq ${throughSeq}. Re-read files before relying on their contents.)${changedLine(changed)}`;
  return clip(`${header}\n\n${text}`, SUMMARY_MAX_CHARS);
}

/** A run step's user/assistant text for the mid-run transcript, or null. */
function runTurnText(message: ChatCompletionMessageParam): string | null {
  if (typeof message.content !== 'string' || !message.content.trim()) return null;
  if (message.role === 'user') return `User: ${clip(message.content, TURN_MAX_CHARS)}`;
  if (message.role === 'assistant') return `Assistant: ${clip(message.content, TURN_MAX_CHARS)}`;
  return null;
}

/**
 * Sectioned-summary messages for a mid-run compaction (the hard cap): this
 * run's own steps from `start`, clipped like the between-run transcript,
 * with the evidence log of those steps. In a tool loop most steps carry
 * little assistant text, so the log is what says what was done.
 * `previousSummary` is the prior recap's text, when the run already
 * compacted once.
 */
export function buildRunSummaryMessages(input: {
  messages: ChatCompletionMessageParam[];
  start: number;
  /** End of the steps the summary replaces (exclusive); default: the end. Steps after it stay in the prompt. */
  end?: number;
  previousSummary?: string;
  /** The run's tool traits (default: the built-in table). */
  traitsOf?: TraitsOf;
}): ChatCompletionMessageParam[] {
  const folded = input.messages.slice(0, input.end ?? input.messages.length);
  const transcript = fitTranscript(
    folded
      .slice(input.start)
      .map(runTurnText)
      .filter((line): line is string => line !== null),
  );
  const evidence = evidenceLog(toolFactsFromMessages(folded, input.start), {
    maxLines: SUMMARY_EVIDENCE_MAX_LINES,
    unit: 'step',
    ...(input.traitsOf ? { traitsOf: input.traitsOf } : {}),
  });
  const parts = [
    ...(input.previousSummary
      ? [`Earlier summary (update it; keep what still holds):\n${input.previousSummary}`]
      : []),
    `Transcript:\n${transcript}`,
    ...(evidence ? [evidence] : []),
  ];
  return [
    { role: 'system', content: INSTRUCTION },
    { role: 'user', content: parts.join('\n\n') },
  ];
}

/**
 * The mid-run variant of `acceptSectionedSummary`: the same shape check,
 * with a header that names the run's steps (there is no ledger seq to
 * cite). The clip is the summary's budget: it bounds what the recap message
 * adds to the prompt, so the compacted run lands under the hard cap
 * whenever the kept steps leave room. `changed` (`changedFilesFrom`) names
 * the files the steps changed, as in the between-run header.
 */
export function acceptRunSummary(reply: string, changed: readonly string[] = []): string | null {
  const text = reply.trim();
  if (missingSections(text) > 1) return null;
  const header = `(Model-written summary of this run's earlier steps. Re-read files before relying on their contents.)${changedLine(changed)}`;
  return clip(`${header}\n\n${text}`, SUMMARY_MAX_CHARS);
}
