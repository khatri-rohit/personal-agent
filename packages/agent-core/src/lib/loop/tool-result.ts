/** From what a tool returned to what the prompt gets: capped, answered with a pointer when it repeats, noted when it should have been batched. */
import { CHARS_PER_TOKEN } from '@agent/agent-models';

import { EPHEMERAL_NOTE } from '../context/read-dedupe';
import { estimatePromptTokens } from '../model/estimate-prompt-tokens';
import { getSkill } from '../skills/catalog';
import { skillAlreadyLoadedNote, skillBodyInPrompt } from '../tools/load-skill';
import type { RunState } from './run-state';
import { tracePolicyDecision, traceStep } from './trace-step';

type ReturnedCall = {
  toolCallId: string;
  toolName: string;
  args: Record<string, unknown>;
};

/** The text of a finished call as the prompt gets it. Keeps the run's read, skill and re-read books. */
export function shapeToolResult(
  s: RunState,
  call: ReturnedCall,
  raw: string,
): string {
  return withSerialReadNote(s, call.toolName, shape(s, call, raw));
}

/** Whether this result is of a change to the workspace that went through. */
export function changeSucceeded(
  s: RunState,
  toolName: string,
  result: string,
): boolean {
  if (s.traitsOf(toolName)?.effect !== 'change') return false;
  return s.tools.byName.get(toolName)?.classify?.(result).outcome !== 'error';
}

function shape(s: RunState, call: ReturnedCall, raw: string): string {
  const { toolName, args } = call;
  const result = cappedOutput(s, toolName, raw);
  const traits = s.traitsOf(toolName);
  const filePath = traits?.file?.(args) ?? null;
  if (traits?.restores?.(args) && !result.startsWith('Error')) {
    traceStep(s, {
      type: 'context_restored',
      toolCallId: call.toolCallId,
      kind: 'recall',
    });
  }
  if (traits?.lineRange)
    return filePath === null
      ? result
      : shapeFileRead(s, call, filePath, result);
  if (traits?.dependsOn === 'workspace') return shapeSearch(s, call, result);
  if (toolName === 'web_fetch') return withWebSliceNote(s, args, result);
  if (
    toolName === 'load_skill' &&
    !result.startsWith('Skill not found') &&
    !result.startsWith('Error:')
  )
    return shapeSkillLoad(s, call, result);
  if (changeSucceeded(s, toolName, result)) {
    if (filePath !== null) s.readDedupe.invalidatePath(filePath);
  } else if (traits?.effect === 'command') {
    s.readDedupe.clear();
  }
  return result;
}

function cappedOutput(s: RunState, toolName: string, raw: string): string {
  const cap = s.tools.byName.get(toolName)?.outputCap;
  return cap !== undefined && raw.length > cap
    ? `${raw.slice(0, cap)}\n\n(${toolName} output capped at ${cap} chars)`
    : raw;
}

function shapeFileRead(
  s: RunState,
  call: ReturnedCall,
  path: string,
  result: string,
): string {
  const { toolCallId, toolName, args } = call;
  const shaped = s.readDedupe.apply(
    path,
    args,
    result,
    s.iterations,
    toolCallId,
  );
  if (shaped.restored) {
    traceStep(s, {
      type: 'context_restored',
      toolCallId,
      kind: shaped.restored,
      path,
    });
    if (!s.reread.spend(path, result.length)) {
      s.ephemeralCalls.add(toolCallId);
      tracePolicyDecision(
        s,
        'guard',
        ['reread_budget'],
        're-read past the run budget: served once, then carded',
        { path, chars: result.length },
      );
      return `${shaped.text}\n\n${EPHEMERAL_NOTE}`;
    }
  }
  if (shaped.deduped) traceDedupe(s, toolName, { path });
  return shaped.text;
}

function shapeSearch(s: RunState, call: ReturnedCall, result: string): string {
  const answered = s.readDedupe.applySearch(
    call.toolName,
    call.args,
    result,
    s.iterations,
    call.toolCallId,
  );
  if (answered !== result) traceDedupe(s, call.toolName);
  return answered;
}

function traceDedupe(
  s: RunState,
  toolName: string,
  inputs?: { path: string },
): void {
  tracePolicyDecision(
    s,
    'guard',
    [`dedupe_answered:${toolName}`],
    'identical result still in context',
    inputs,
  );
}

function shapeSkillLoad(
  s: RunState,
  { toolCallId, args }: ReturnedCall,
  result: string,
): string {
  const name = String(args.skill_name ?? '').trim();
  const file =
    typeof args.file === 'string' && args.file.trim()
      ? args.file.trim()
      : undefined;
  if (!file && skillBodyInPrompt(s.prompt.list, name)) {
    tracePolicyDecision(
      s,
      'guard',
      ['dedupe_answered:load_skill'],
      'skill instructions already in context',
    );
    return skillAlreadyLoadedNote(getSkill(name)?.name ?? name);
  }
  if (!file) s.skillLoads.set(toolCallId, name);
  const scope = getSkill(name)?.scope;
  traceStep(s, {
    type: 'skill_loaded',
    name,
    ...(file ? { file } : {}),
    tokens: Math.ceil(result.length / CHARS_PER_TOKEN),
    source: 'model',
    ...(scope ? { scope } : {}),
  });
  return result;
}

function withSerialReadNote(
  s: RunState,
  toolName: string,
  result: string,
): string {
  if (!s.serialReads.takeNote()) return result;
  const turns = s.serialReads.turns;
  traceStep(s, {
    type: 'tool_note',
    toolName,
    note: 'serial_reads',
    count: turns,
  });
  if (s.flags.stateCard) return result; // the card says it
  const perCall = estimatePromptTokens(s.prompt.list, s.tools.definitions);
  return `${result}\n\n(note) ${turns} turns in a row each made one read call, and every turn re-sends ~${Math.round(perCall / 1000)}k tokens of context. Put independent reads and searches in one turn; they run in parallel.`;
}

function withWebSliceNote(
  s: RunState,
  args: Record<string, unknown>,
  result: string,
): string {
  const count = s.webSources.sliceNoteDue(args, result);
  if (count === undefined) return result;
  traceStep(s, {
    type: 'tool_note',
    toolName: 'web_fetch',
    note: 'web_slices',
    count,
  });
  const delegate = s.can.delegate
    ? ', or delegate(explore) to read a long source for you'
    : '';
  return `${result}\n\n(note) ${count} slices of this source read in order; every slice stays in context. Use query="…" to jump to what you need${delegate}.`;
}
