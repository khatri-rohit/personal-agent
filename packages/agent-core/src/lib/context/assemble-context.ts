/** Assemble the thread prompt: the text in front, the ledger tape, and this send's own context. */
import type { ChatCompletionMessageParam } from 'openai/resources/chat/completions';

import {
  CALL_CUT_OFF_TEXT,
  DEFAULT_CONTEXT_BUDGET,
  DEFAULT_HARNESS_FLAGS,
  formatThreadPlanForPrompt,
  isThreadPlanEmpty,
  type ContextBudget,
  type ContextReport,
  type HarnessFlags,
  type LedgerEnvelope,
  type MemoryFiles,
  type ModeName,
  type RunPosture,
  type Snapshot,
  type ThreadLastRun,
  type ThreadPlan,
} from '@agent/agent-models';

import { buildSystemPrompt } from '../prompts/system-prompt';
import { formatSkillsCatalog, listSkills } from '../skills/catalog';
import { traitsResolver } from '../tools/traits';
import type { ToolRegistry } from '../tools/types';
import { measureContext } from './context-report';
import { projectLedger } from './ledger-tape';
import { HARNESS_CONTEXT_CLOSE, HARNESS_CONTEXT_OPEN } from './message-origin';
import {
  buildMemoryPrompt,
  buildRulesPrompt,
  compactedTurns,
  formatLastRunPrompt,
} from './prefix-text';
import { buildEvidenceLog, buildSituationCard } from './situation';

type AssembleContextInput = {
  tools: ToolRegistry;
  memory: MemoryFiles;
  snapshot: Snapshot | null;
  envelopes: LedgerEnvelope[];
  mode?: ModeName;
  posture?: RunPosture;
  plan?: ThreadPlan | null;
  lastRun?: ThreadLastRun | null;
  flags?: HarnessFlags;
  carriedRecord?: string | null;
};

/**
 * One result per tool call, as every provider requires. A call without one
 * (the process ended first) gets a result that says so; a result without its
 * call (that ledger line was damaged) is left out.
 */
export function pairToolResults(
  messages: ChatCompletionMessageParam[],
): ChatCompletionMessageParam[] {
  const answered = new Set<string>();
  for (const message of messages) {
    if (message.role === 'tool' && typeof message.tool_call_id === 'string') {
      answered.add(message.tool_call_id);
    }
  }
  const called = new Set<string>();
  const out: ChatCompletionMessageParam[] = [];
  for (const message of messages) {
    if (message.role === 'tool' && !called.has(message.tool_call_id)) continue;
    out.push(message);
    if (message.role !== 'assistant' || !message.tool_calls?.length) continue;
    for (const call of message.tool_calls) {
      called.add(call.id);
      if (answered.has(call.id)) continue;
      out.push({
        role: 'tool',
        tool_call_id: call.id,
        content: CALL_CUT_OFF_TEXT,
      });
      answered.add(call.id);
    }
  }
  return out;
}

type AssembleContextResult = {
  messages: ChatCompletionMessageParam[];
  report: ContextReport;
};

function withHarnessContext(
  turn: ChatCompletionMessageParam[],
  blocks: string[],
): ChatCompletionMessageParam[] | null {
  if (blocks.length === 0) return turn;
  const first = turn[0];
  if (!first || first.role !== 'user') return null;
  const header = [HARNESS_CONTEXT_OPEN, ...blocks, HARNESS_CONTEXT_CLOSE].join(
    '\n\n',
  );
  const content: ChatCompletionMessageParam['content'] =
    typeof first.content === 'string'
      ? `${header}\n\n${first.content}`
      : [{ type: 'text', text: header }, ...first.content];
  return [
    { role: 'user', content } as ChatCompletionMessageParam,
    ...turn.slice(1),
  ];
}

/**
 * Pure assembler. Same envelopes + memory + snapshot → same messages.
 * Stubbing is free and deterministic; compaction is reported, not performed.
 * The ContextReport here is the measured “used” meter source after turns —
 * not a keystroke-hot estimate path (web must not spam assemble on typing).
 *
 * Cache contract: the returned messages are ordered stable-first (system,
 * memory, plan, mentions, brief) then volatile (tail, current turn). The
 * loop mutates this array in-place by appending tool results — it never
 * copies or reorders the prefix. Providers with prompt caching (OpenAI
 * automatic prefix cache, Ollama context reuse) can exploit this: the
 * frozen prefix is byte-stable across iterations within a run, so only the
 * growing tail is "new" work. The only per-run variance in the prefix is
 * `today()` in the system prompt, which is stable within a calendar day.
 */
export function assembleContext(
  input: AssembleContextInput,
  budget: ContextBudget = DEFAULT_CONTEXT_BUDGET,
): AssembleContextResult {
  const flags = input.flags ?? DEFAULT_HARNESS_FLAGS;
  const system = buildSystemPrompt(
    input.tools,
    input.mode,
    input.posture ?? 'agent',
    {
      compactHome: flags.compactHomePrompt,
      stateCard: flags.stateCard,
      planTrigger: flags.planTrigger,
    },
  );
  const skills = input.tools.byName.has('load_skill')
    ? formatSkillsCatalog(listSkills())
    : '';
  const memory = buildMemoryPrompt(input.memory);
  const rules = buildRulesPrompt(input.memory);
  const plan =
    input.plan && !isThreadPlanEmpty(input.plan)
      ? formatThreadPlanForPrompt(input.plan)
      : '';
  const record = input.carriedRecord?.trim() ?? '';
  const compacted = compactedTurns(input.snapshot, input.envelopes);
  const brief = [compacted, record].filter(Boolean).join('\n\n');
  const lastRun = input.lastRun ? formatLastRunPrompt(input.lastRun) : '';

  const foldedThrough = input.snapshot?.throughSeq ?? 0;
  const tape = projectLedger(
    input.envelopes.filter((envelope) => envelope.seq > foldedThrough),
    {
      budget,
      flags,
      traitsOf: traitsResolver((name) => input.tools.byName.get(name)?.traits),
    },
  );
  const situation = flags.situationCard
    ? [
        buildSituationCard({
          envelopes: input.envelopes,
          lastUserSeq: tape.currentSeq,
        }),
        buildEvidenceLog(input.envelopes),
      ]
        .filter(Boolean)
        .join('\n\n')
    : '';

  const tieredTurn = flags.promptTiers
    ? withHarnessContext(
        tape.current,
        [plan, lastRun, situation].filter(Boolean),
      )
    : null;
  const messages = pairToolResults(
    tieredTurn
      ? [
          ...systemMessages(
            [system, skills, memory, rules, brief].filter(Boolean).join('\n\n'),
          ),
          ...tape.earlier,
          ...tieredTurn,
        ]
      : [
          ...systemMessages(system, skills, memory, rules, brief),
          ...tape.earlier,
          ...systemMessages(plan, lastRun, situation),
          ...tape.current,
        ],
  );

  return {
    messages,
    report: measureContext({
      budget,
      tools: input.tools,
      text: {
        system,
        skills,
        memory,
        rules,
        plan,
        compacted,
        record,
        situation,
        lastRun,
      },
      conversation: [...tape.earlier, ...tape.current],
      stubbedToolResults: tape.stubbedToolResults,
    }),
  };
}

/** One system message per text that has something to say. */
function systemMessages(...texts: string[]): ChatCompletionMessageParam[] {
  return texts
    .filter(Boolean)
    .map((content) => ({ role: 'system' as const, content }));
}
