/** Situation card facts from tool rows: files touched, checks, evidence log. */
import type { ChatCompletionMessageParam } from 'openai/resources/chat/completions';
import { clip, legacyToolOutcome, type LedgerEnvelope, type ToolOutcome } from '@agent/agent-models';

import { builtinToolTraits, parseToolArgs, type TraitsOf } from '../tools/traits';

const LEAD_MAX = 280;
const EVIDENCE_MAX_LINES = 12;
const FAILED_PREFIX = 'Tool execution failed:';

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

function evidenceLine(info: CallInfo, content: string, traitsOf: TraitsOf): string | null {
  if (content.startsWith(FAILED_PREFIX)) {
    return `${info.name} failed: ${clip(content.slice(FAILED_PREFIX.length), 160)}`;
  }
  const traits = traitsOf(info.name);
  if (traits?.effect === 'change') {
    const path = traits.file?.(info.args) ?? '?';
    return `${info.name} ${path} → ${clip(content.split('\n')[0] ?? '', 140)}`;
  }
  if (traits?.effect === 'command') {
    const command = traits.repeatKey?.(info.args) ?? '?';
    const status = content.split('\n')[1]?.trim() ?? '';
    const outcome = /^(exit|signal) /.test(status) ? status : clip(content, 120);
    return `${info.name} \`${clip(command, 100)}\` → ${outcome}`;
  }
  return null;
}

type ToolFact = {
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
        calls.set(call.id, { name: call.function.name, args: parseToolArgs(call.function.arguments) });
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

/** `certain`: at least one edit of it was seen to land. */
export type ChangedFile = { path: string; certain: boolean };

/** A changed file as a summary names it: one that only may have changed says so. */
export function changedFileLabel({ path, certain }: ChangedFile): string {
  return certain ? path : `${path} (not certain: the edit was cut off)`;
}

/**
 * Files the facts changed, each once, in the order of their last change.
 * An edit that was refused, threw or was not applied changed nothing. One
 * whose end nobody saw may have, so its file counts, as not certain.
 */
export function changedFiles(facts: readonly ToolFact[], traitsOf: TraitsOf = builtinToolTraits): ChangedFile[] {
  const order = new Map<string, boolean>();
  for (const fact of facts) {
    if (fact.outcome !== 'ok' && fact.outcome !== 'unknown') continue;
    const traits = traitsOf(fact.name);
    if (traits?.effect !== 'change') continue;
    const path = traits.file?.(fact.args);
    if (!path) continue;
    const certain = fact.outcome === 'ok' || order.get(path) === true;
    order.delete(path);
    order.set(path, certain);
  }
  return [...order].map(([path, certain]) => ({ path, certain }));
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
