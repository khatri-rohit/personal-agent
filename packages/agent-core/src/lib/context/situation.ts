import type { ChatCompletionMessageParam } from 'openai/resources/chat/completions';
import { legacyToolOutcome, type LedgerEnvelope, type ToolOutcome } from '@agent/agent-models';

import { builtinToolTraits, type TraitsOf } from '../tools/traits';

/**
 * Deterministic per-send context, built from the ledger with no model call.
 *
 * The situation card puts the lead of the previous answer next to the new
 * message, so a correction or pushback is hard to miss. The evidence log
 * lists what the harness recorded (edits, commands and their exit codes,
 * failed calls) from the whole ledger, so it survives compaction and
 * follows a rewind (the ledger is truncated, the log is rebuilt).
 *
 * What a call counts as (a change, a command, which file) comes from its
 * tool's traits, passed in as `traitsOf`. A run passes its own resolver;
 * the host, which reads the ledger without the run's registry, gets the
 * built-in table.
 */

const LEAD_MAX = 280;
const EVIDENCE_MAX_LINES = 12;
const FAILED_PREFIX = 'Tool execution failed:';

function clip(text: string, max: number): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

/** First sentence of the first prose line; null when the answer opens with code or is empty. */
function leadOf(content: string): string | null {
  const line = content
    .split('\n')
    .map((row) => row.replace(/^#+\s*/, '').trim())
    .find((row) => row.length > 0);
  if (!line || line.startsWith('```')) return null;
  const sentence = /^(.+?[.!?])(\s|$)/.exec(line)?.[1] ?? line;
  return clip(sentence, LEAD_MAX);
}

export function buildSituationCard(input: {
  envelopes: LedgerEnvelope[];
  /** Seq of the current user message; the previous answer is before it. */
  lastUserSeq: number | undefined;
}): string | null {
  if (input.lastUserSeq === undefined) return null;
  let lead: string | null = null;
  for (let i = input.envelopes.length - 1; i >= 0; i--) {
    const envelope = input.envelopes[i];
    if (!envelope || envelope.seq >= input.lastUserSeq) continue;
    const { record } = envelope;
    if (record.role !== 'assistant' || record.tool_calls?.length) continue;
    lead = leadOf(record.content ?? '');
    if (lead) break;
  }
  if (!lead) return null;
  return [
    '# Situation',
    `Your previous answer began: "${lead}"`,
    'Read the new message against it. If it corrects, rejects, or narrows that answer, follow the new message and say what changed.',
  ].join('\n');
}

type CallInfo = { name: string; args: Record<string, unknown> };

function parseArgs(raw: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function evidenceLine(info: CallInfo, content: string, traitsOf: TraitsOf): string | null {
  if (content.startsWith(FAILED_PREFIX)) {
    return `${info.name} failed: ${clip(content.slice(FAILED_PREFIX.length), 160)}`;
  }
  // What counts is decided by the tool's traits: changes and commands.
  const traits = traitsOf(info.name);
  if (traits?.effect === 'change') {
    const path = traits.file?.(info.args) ?? '?';
    return `${info.name} ${path} → ${clip(content.split('\n')[0] ?? '', 140)}`;
  }
  if (traits?.effect === 'command') {
    const command = traits.repeatKey?.(info.args) ?? '?';
    // `cwd: …`, then `exit <n>` / `signal <name>`; blocked runs return one line.
    const status = content.split('\n')[1]?.trim() ?? '';
    const outcome = /^(exit|signal) /.test(status) ? status : clip(content, 120);
    return `${info.name} \`${clip(command, 100)}\` → ${outcome}`;
  }
  return null;
}

/**
 * One tool outcome the harness recorded: the call and what came back.
 * Parsed once at the boundary (a ledger row or a live prompt message), so
 * the evidence log and the changed-files list read the same facts.
 * `turn`: the user turn (ledger) or the step (live run) it belongs to.
 * `outcome`: what the harness stored for the call (its ledger row, or the
 * run's record mid-run); rows written before outcomes were stored read
 * through `legacyToolOutcome`.
 */
export type ToolFact = {
  turn: number;
  name: string;
  args: Record<string, unknown>;
  content: string;
  outcome: ToolOutcome;
};

type FactRow = {
  role: string;
  content?: unknown;
  tool_calls?: Array<{ id: string; type: string; function?: { name: string; arguments: string } }> | null;
  tool_call_id?: string;
};

/** Facts from rows in order; `newTurn` says which rows start a turn, `outcomeOf` what a tool row's call stored. */
function factsOf(
  rows: Iterable<FactRow>,
  newTurn: (row: FactRow) => boolean,
  outcomeOf: (row: FactRow, index: number) => ToolOutcome | undefined,
): ToolFact[] {
  const calls = new Map<string, CallInfo>();
  const facts: ToolFact[] = [];
  let turn = 0;
  let index = -1;
  for (const row of rows) {
    index += 1;
    if (newTurn(row)) turn += 1;
    if (row.role === 'assistant') {
      for (const call of row.tool_calls ?? []) {
        if (call.type !== 'function' || !call.function) continue;
        calls.set(call.id, { name: call.function.name, args: parseArgs(call.function.arguments) });
      }
      continue;
    }
    if (row.role !== 'tool' || typeof row.content !== 'string' || !row.tool_call_id) continue;
    const info = calls.get(row.tool_call_id);
    if (info) {
      const outcome = outcomeOf(row, index) ?? legacyToolOutcome(row.content);
      facts.push({ turn, ...info, content: row.content, outcome });
    }
  }
  return facts;
}

/** Tool facts of a ledger, numbered by user turn. */
export function toolFactsFromEnvelopes(envelopes: LedgerEnvelope[]): ToolFact[] {
  return factsOf(
    envelopes.map((envelope) => envelope.record as unknown as FactRow),
    (row) => row.role === 'user',
    (_row, index) => envelopes[index]?.toolOutcome,
  );
}

/**
 * Tool facts of live prompt messages from `from`, numbered by step (an
 * assistant turn with tool calls). `outcomeOf`: the outcome the run's record
 * stored for a call (`ToolCallRecord.outcomeOf`).
 */
export function toolFactsFromMessages(
  messages: readonly ChatCompletionMessageParam[],
  from: number,
  outcomeOf?: (toolCallId: string) => ToolOutcome | undefined,
): ToolFact[] {
  return factsOf(
    messages.slice(from) as unknown as FactRow[],
    (row) => row.role === 'assistant' && (row.tool_calls?.length ?? 0) > 0,
    (row) => (row.tool_call_id ? outcomeOf?.(row.tool_call_id) : undefined),
  );
}

/**
 * Files the facts changed, each once, in the order of their last change.
 * Only changes whose stored outcome is `ok`: an edit that was refused,
 * threw or was not applied changed nothing.
 */
export function changedFiles(facts: readonly ToolFact[], traitsOf: TraitsOf = builtinToolTraits): string[] {
  const order = new Map<string, number>();
  facts.forEach((fact, index) => {
    if (fact.outcome !== 'ok') return;
    const traits = traitsOf(fact.name);
    if (traits?.effect !== 'change') return;
    const path = traits.file?.(fact.args);
    if (!path) return;
    order.delete(path);
    order.set(path, index);
  });
  return [...order.keys()];
}

/** The evidence log of these facts, newest `maxLines`; null when nothing is worth a line. */
export function evidenceLog(
  facts: readonly ToolFact[],
  options: { maxLines?: number; unit?: 'turn' | 'step'; traitsOf?: TraitsOf } = {},
): string | null {
  const unit = options.unit ?? 'turn';
  const traitsOf = options.traitsOf ?? builtinToolTraits;
  const lines: string[] = [];
  for (const fact of facts) {
    const line = evidenceLine(fact, fact.content, traitsOf);
    if (line) lines.push(`- ${unit} ${fact.turn}: ${line}`);
  }
  if (lines.length === 0) return null;
  return [
    '# Evidence log (recorded by the harness, newest last)',
    ...lines.slice(-(options.maxLines ?? EVIDENCE_MAX_LINES)),
  ].join('\n');
}

export function buildEvidenceLog(envelopes: LedgerEnvelope[]): string | null {
  return evidenceLog(toolFactsFromEnvelopes(envelopes));
}

/**
 * Files the facts named, each once, newest last: the file a tool's traits
 * say it works on, else a `path` argument (a tool without traits).
 */
export function touchedFiles(facts: readonly ToolFact[], traitsOf: TraitsOf = builtinToolTraits): string[] {
  const order = new Map<string, number>();
  facts.forEach((fact, index) => {
    const named = traitsOf(fact.name)?.file?.(fact.args) ?? fact.args.path;
    if (typeof named !== 'string' || !named.trim()) return;
    order.delete(named.trim());
    order.set(named.trim(), index);
  });
  return [...order.keys()];
}

/** Commands the facts ran (a `command` tool's repeat key), in order. */
export function commandsRun(facts: readonly ToolFact[], traitsOf: TraitsOf = builtinToolTraits): string[] {
  return facts.flatMap((fact) => {
    const traits = traitsOf(fact.name);
    const command = traits?.effect === 'command' ? traits.repeatKey?.(fact.args) : null;
    return command ? [command] : [];
  });
}
