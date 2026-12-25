/** Everything a child run needs before it starts: tools, effort, budget, thread, and its opening messages. */
import type { ChatCompletionMessageParam } from 'openai/resources/chat/completions';

import {
  BRIEF_USER_REQUEST_MAX_CHARS,
  childAllocation,
  compactionMarks,
  DEFAULT_CONTEXT_BUDGET,
  type ContextBudget,
  type SubagentReport,
  type SubagentSpec,
  type SubagentThoroughness,
} from '@agent/agent-models';

import { CHILD_STRIPPED_TOOLS, type SubagentProfile } from '../agents/types';
import { pairToolResults } from '../context/assemble-context';
import { manageWorkingSet } from '../context/working-set';
import type { SubagentParent } from '../loop/types';
import { estimatePromptTokens } from '../model/estimate-prompt-tokens';
import { earnedThoroughness } from '../policy';
import { getSkill } from '../skills/catalog';
import { createToolRegistry, listTools } from '../tools/registry';
import { traitsResolver } from '../tools/traits';
import type { ToolRegistry } from '../tools/types';
import { traceDelegation, type SubagentHost } from './host';
import {
  buildAdvisorQuestion,
  buildBrief,
  buildSubagentPrompt,
  childSkills,
  type SiblingBrief,
} from './prompt';
import { createReportTool } from './report';

/** One brief on its way to a run. */
export type ChildRequest = {
  spec: SubagentSpec;
  parent: SubagentParent;
  profile: SubagentProfile;
  siblings: SiblingBrief[];
  subRunId: string;
};

/** The child cannot start; the message tells the parent model why, and what to do instead. */
export class ChildRefused extends Error {
  constructor(
    message: string,
    readonly threadId = '',
  ) {
    super(message);
  }
}

const NO_BUDGET =
  'No run budget left for a sub-agent. Finish the work yourself.';

/** The profile's tools the parent has too, plus `report`; `report()` is what the child reported. */
export function childTools({ parent, profile }: ChildRequest): {
  tools: ToolRegistry;
  report: () => SubagentReport | undefined;
} {
  const stripped = new Set<string>(CHILD_STRIPPED_TOOLS);
  const allowed = profile.tools.filter(
    (name) => parent.toolNames.includes(name) && !stripped.has(name),
  );
  let report: SubagentReport | undefined;
  const reportTool = profile.report
    ? [
        createReportTool((value) => {
          report = value;
        }),
      ]
    : [];
  return {
    tools: createToolRegistry(
      [...listTools(), ...reportTool],
      [...allowed, ...reportTool.map((tool) => tool.definition.function.name)],
      parent.posture,
    ),
    report: () => report,
  };
}

/** The effort the brief gets: `thorough` is earned by resuming a child. */
export function childEffort({
  spec,
  parent,
  profile,
}: ChildRequest): SubagentThoroughness | undefined {
  const earned = earnedThoroughness(
    spec.thoroughness,
    profile.defaultThoroughness,
    Boolean(spec.resume),
  );
  if (earned.capped) {
    traceDelegation(
      parent,
      'effort_capped:thorough',
      'thorough is granted only when resuming a sub-agent',
      {
        requested: spec.thoroughness ?? profile.defaultThoroughness ?? 'none',
        granted: 'medium',
      },
    );
  }
  return earned.thoroughness;
}

export type ChildAllocation = NonNullable<ReturnType<typeof childAllocation>>;

/** The child's limits out of what the parent has left and has not promised to others. */
export function allocateChild(
  { parent, profile }: ChildRequest,
  thoroughness: SubagentThoroughness | undefined,
  promised: number,
  threadId?: string,
): ChildAllocation {
  const allocation = childAllocation({
    profile: profile.limits,
    ...(thoroughness ? { thoroughness } : {}),
    ...(parent.remainingPromptTokens !== undefined
      ? { parentRemaining: parent.remainingPromptTokens }
      : {}),
    promised,
  });
  if (!allocation) throw new ChildRefused(NO_BUDGET, threadId);
  return allocation;
}

/** Refuse before a thread exists: the account is at its limit, or a fork does not fit its share. */
export function checkAffordable(
  { parent, profile }: ChildRequest,
  allocation: ChildAllocation,
): void {
  const paused = parent.capacity?.pauseReason();
  if (paused)
    throw new ChildRefused(
      `Account usage limit: ${paused}. Do not delegate now.`,
    );
  if (profile.context !== 'fork' || parent.remainingPromptTokens === undefined)
    return;
  const available = allocation.maxPromptTokens;
  const needed = estimatePromptTokens(parent.forkMessages());
  if (needed > available)
    throw new ChildRefused(
      `Not enough run budget for advisor: this conversation is ~${needed} tokens and its share is ${available}. Decide yourself.`,
    );
}

/** The child's thread: the one to resume, with its history, or a new one. */
export async function childThread(
  { spec, parent, profile }: ChildRequest,
  host: SubagentHost,
): Promise<{ threadId: string; history: ChatCompletionMessageParam[] }> {
  if (!spec.resume) {
    const { id } = await host.createThread({
      title: clampTitle(spec.objective),
      model: parent.model,
      ...(parent.workspaceRoot ? { workspaceRoot: parent.workspaceRoot } : {}),
      parentThreadId: parent.threadId,
      parentRunId: parent.runId,
      profile: profile.name,
    });
    return { threadId: id, history: [] };
  }
  const info = host.childInfo(spec.resume);
  if (info?.parentThreadId !== parent.threadId)
    throw new ChildRefused(
      `Cannot resume ${spec.resume}: not a sub-agent of this thread.`,
    );
  if (profile.context === 'fork')
    throw new ChildRefused(
      'advisor cannot be resumed: it reads this conversation fresh each time. Ask a new question.',
    );
  if (info.profile && info.profile !== profile.name)
    throw new ChildRefused(
      `Cannot resume ${spec.resume} as ${profile.name}: it was started as ${info.profile}.`,
    );
  return {
    threadId: spec.resume,
    history: pairToolResults(await host.loadMessages(spec.resume)),
  };
}

export type ChildOpening = {
  messages: ChatCompletionMessageParam[];
  contextBudget: ContextBudget;
};

/** The messages the child starts with: the parent's conversation for a fork, its own prompt and brief otherwise. */
export async function childOpening(
  request: ChildRequest,
  host: SubagentHost,
  child: {
    threadId: string;
    history: ChatCompletionMessageParam[];
    tools: ToolRegistry;
    thoroughness: SubagentThoroughness | undefined;
  },
): Promise<ChildOpening> {
  const { spec, parent, profile, siblings } = request;
  const { threadId, history, tools, thoroughness } = child;
  if (profile.context === 'fork') {
    return {
      messages: [
        ...parent.forkMessages(),
        { role: 'user', content: buildAdvisorQuestion(spec) },
      ],
      contextBudget: parent.contextBudget,
    };
  }

  const agentsMd =
    profile.rules && parent.workspaceRoot
      ? await host.agentsMd(parent.workspaceRoot)
      : '';
  const system = buildSubagentPrompt({
    profile,
    toolNames: [...tools.byName.keys()],
    ...(parent.workspaceRoot ? { workspaceRoot: parent.workspaceRoot } : {}),
    agentsMd,
    skills: boundSkills(request, host, threadId),
  });

  const userRequest =
    profile.context === 'diff' ? parent.userRequest : undefined;
  const fullRequestSha =
    userRequest &&
    userRequest.length > BRIEF_USER_REQUEST_MAX_CHARS &&
    tools.byName.has('recall')
      ? await host.putBlob(threadId, userRequest)
      : undefined;
  const brief = buildBrief(thoroughness ? { ...spec, thoroughness } : spec, {
    siblings,
    ...(userRequest ? { userRequest } : {}),
    ...(fullRequestSha ? { fullRequestSha } : {}),
    ...(profile.context === 'diff' && parent.plan ? { plan: parent.plan } : {}),
  });
  const opening: ChildOpening = {
    messages: [
      { role: 'system', content: system },
      ...history,
      { role: 'user', content: brief },
    ],
    contextBudget: await host.contextBudget(parent.model),
  };
  if (parent.flags.resumeBudget && history.length > 0)
    await boundResumedHistory(opening, tools, parent, (text) =>
      host.putBlob(threadId, text),
    );
  return opening;
}

/** The skills whose instructions go into the child's prompt, each traced as loaded. */
function boundSkills(
  { parent, profile, subRunId }: ChildRequest,
  host: SubagentHost,
  threadId: string,
): { name: string; body: string }[] {
  const bound = childSkills([
    ...profile.skills,
    ...(profile.inheritPickedSkills ? (parent.pinnedSkills ?? []) : []),
  ]);
  const trace = host.trace(threadId);
  for (const skill of bound) {
    const scope = getSkill(skill.name)?.scope;
    trace?.({
      type: 'skill_loaded',
      runId: subRunId,
      name: skill.name,
      tokens: Math.ceil(skill.body.length / 4),
      source: profile.skills.includes(skill.name) ? 'profile' : 'pick',
      ...(scope ? { scope } : {}),
    });
  }
  return bound;
}

const RESUME_KEEP_STEPS = DEFAULT_CONTEXT_BUDGET.inRunKeepToolResults;

/** A resumed history over the compaction mark is replayed with its older results as cards. */
async function boundResumedHistory(
  { messages, contextBudget: budget }: ChildOpening,
  tools: ToolRegistry,
  parent: SubagentParent,
  putBlob: (text: string) => Promise<string>,
): Promise<void> {
  const before = estimatePromptTokens(messages);
  const mark = compactionMarks(budget).at;
  if (before <= mark) return;

  const stepOf = new Map<string, number>();
  let steps = 0;
  for (const message of messages) {
    if (message.role !== 'assistant' || !message.tool_calls?.length) continue;
    steps += 1;
    for (const call of message.tool_calls) stepOf.set(call.id, steps);
  }
  const evicted = await manageWorkingSet(
    {
      messages,
      runStart: 1,
      budget: { ...budget, inRunKeepToolResults: RESUME_KEEP_STEPS },
      tools: [],
      traitsOf: traitsResolver((name) => tools.byName.get(name)?.traits),
    },
    {
      iteration: steps,
      callIteration: (id) => stepOf.get(id),
      lastTouch: () => undefined,
      isUnchecked: () => false,
    },
    putBlob,
    { marks: { high: mark, low: mark } },
  );
  traceDelegation(
    parent,
    'resume_bounded',
    'resumed sub-agent history over the compaction mark; older results replayed as cards',
    {
      beforeTokens: before,
      afterTokens: estimatePromptTokens(messages),
      evicted: evicted?.evicted ?? 0,
      mark,
    },
  );
}

function clampTitle(text: string): string {
  const words = text.trim().split(/\s+/).filter(Boolean).slice(0, 7);
  return words.length ? words.join(' ') : 'Sub-agent';
}
