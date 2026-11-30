import type { ChatCompletionMessageParam } from 'openai/resources/chat/completions';
import type { LedgerEnvelope, Snapshot } from '@agent/agent-models';

import { buildEvidenceLog } from './situation';

/**
 * Sectioned summary for compaction: one bounded model call over the
 * compacted turns — between runs (the host makes the call over ledger
 * envelopes) or mid-run at the hard cap (the loop makes it over the run's
 * own steps). Pure here; the caller falls back to the extractive snapshot
 * (between runs) or the extractive recap (mid-run) when the call fails,
 * times out, or the reply is not in shape. Tool results are not sent (only
 * user/assistant text and the harness evidence log), so fetched pages
 * cannot steer the summary.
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
const SUMMARY_MAX_CHARS = 8_000;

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

/** Keep the first turn and as many of the newest as fit. */
function fitTranscript(lines: string[]): string {
  const first = lines[0] ?? '';
  const newest: string[] = [];
  let used = first.length;
  for (let i = lines.length - 1; i > 0; i--) {
    const line = lines[i] ?? '';
    if (used + line.length + 2 > TRANSCRIPT_MAX_CHARS) break;
    newest.unshift(line);
    used += line.length + 2;
  }
  const omitted = lines.length - 1 - newest.length;
  return [first, ...(omitted > 0 ? [`(${omitted} turns omitted)`] : []), ...newest].join('\n\n');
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
  const evidence = buildEvidenceLog(compacted);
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
 * told to check file contents instead of trusting it as a record.
 */
export function acceptSectionedSummary(reply: string, throughSeq: number): string | null {
  const text = reply.trim();
  // Tolerate one dropped section; more means the model did not follow the shape.
  if (missingSections(text) > 1) return null;
  const header = `(Model-written summary of turns through ledger seq ${throughSeq}. Re-read files before relying on their contents.)`;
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
 * run's own steps from `start`, clipped like the between-run transcript.
 * `previousSummary` is the prior recap's text, when the run already
 * compacted once.
 */
export function buildRunSummaryMessages(input: {
  messages: ChatCompletionMessageParam[];
  start: number;
  previousSummary?: string;
}): ChatCompletionMessageParam[] {
  const transcript = fitTranscript(
    input.messages
      .slice(input.start)
      .map(runTurnText)
      .filter((line): line is string => line !== null),
  );
  const parts = [
    ...(input.previousSummary
      ? [`Earlier summary (update it; keep what still holds):\n${input.previousSummary}`]
      : []),
    `Transcript:\n${transcript}`,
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
 * whenever the kept steps leave room.
 */
export function acceptRunSummary(reply: string): string | null {
  const text = reply.trim();
  if (missingSections(text) > 1) return null;
  const header = "(Model-written summary of this run's earlier steps. Re-read files before relying on their contents.)";
  return clip(`${header}\n\n${text}`, SUMMARY_MAX_CHARS);
}
