/** What a run starts from: its tools and its prompt, out of the thread, memory, skills, and the workspace. */

import {
  type CarriedCheck,
  isReadOnlyPosture,
  isWorkspaceKind,
  modeForKind,
  normalizeRunPosture,
  normalizeThreadKind,
  uploads,
  type LedgerEnvelope,
  type MemoryTarget,
  type ModeConfig,
  type ProviderId,
  type Thread,
  type ThreadLastRun,
  type ThreadPlan,
  type ContextBudget,
  type ContextWindowMode,
  type HarnessFlags,
  type RunPosture,
} from '@agent/agent-models';
import {
  assembleContext,
  carriedCheck,
  createMemoryTool,
  createPlanTools,
  createReadAttachmentTool,
  createReadThreadTool,
  createRunToolset,
  createSessionSearchTool,
  discoverProofCommands,
  loadWorkspaceRules,
  prepareCarriedRecord,
  getSkill,
  type ProofCatalog,
  type ThreadReadSource,
  type Tool,
  type ToolRegistry,
} from '@agent/agent-core';

import { resolveContextBudget } from '../models/model-runtime';
import type { AgentService } from '../service';
import type { ThreadStore } from '../threads/thread-store';

async function readThreadSource(
  service: Pick<AgentService, 'runs'>,
  store: ThreadStore,
  threadId: string,
): Promise<ThreadReadSource | null> {
  const thread = store.getThread(threadId);
  if (!thread) return null;
  return {
    title: thread.title || 'Untitled thread',
    sourceLabel: isWorkspaceKind(thread.kind)
      ? (thread.workspaceRoot ?? 'Workspace')
      : 'Home',
    running: service.runs.activeRun(threadId) !== undefined,
    envelopes: await store.readLedger(threadId, 0),
  };
}

export type MemoryUpdatedPayload = {
  opId: string;
  target: MemoryTarget;
  action: 'add' | 'patch' | 'remove';
};

export type PlanUpdatedPayload = {
  plan: ThreadPlan;
};

export function lastUserEnvelope(
  envelopes: LedgerEnvelope[],
): LedgerEnvelope | undefined {
  for (let i = envelopes.length - 1; i >= 0; i--) {
    if (envelopes[i].record.role === 'user') return envelopes[i];
  }
  return undefined;
}

function skillNameList(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const names = value
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.trim())
    .filter(Boolean);
  return names;
}

export function resolveRequestedSkills(
  raw: unknown,
  stored?: string[],
): string[] {
  const names =
    skillNameList(
      raw && typeof raw === 'object'
        ? (raw as { requested?: unknown }).requested
        : undefined,
    ) ?? stored;
  if (!names) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const name of names) {
    const skill = getSkill(name);
    if (!skill) continue;
    const key = skill.name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(skill.name);
  }
  return out;
}

export type PrepareRunResult = {
  tools: ToolRegistry;
  messages: ReturnType<typeof assembleContext>['messages'];
  report: ReturnType<typeof assembleContext>['report'];
  mode: ModeConfig;
  posture: RunPosture;
  flags: HarnessFlags;
  proof?: ProofCatalog;
  carriedCheck?: CarriedCheck;
};

/** The thread id of an estimate for a chat that does not exist yet: nothing is stored under it. */
export const DRAFT_THREAD_ID = 'draft';

type RunServices = Pick<AgentService, 'config' | 'memory' | 'threads' | 'runs'>;

type PrepareRunInput = {
  threadId: string;
  thread?: Thread;
  webSearch?: boolean;
  browser?: boolean;
  posture?: RunPosture;
  lastUserSeq: number;
  envelopes: LedgerEnvelope[];
  model: string;
  provider?: ProviderId;
  contextWindowMode?: ContextWindowMode;
  onMemoryUpdated?: (payload: MemoryUpdatedPayload) => void;
  onPlanUpdated?: (payload: PlanUpdatedPayload) => void;
};

/** The tools and the prompt a run on this thread starts with. An estimate takes the same path. */
export async function prepareRun(
  service: RunServices,
  input: PrepareRunInput,
): Promise<PrepareRunResult> {
  const { flags } = service.config;
  const kind = normalizeThreadKind(input.thread?.kind);
  const mode = modeForKind(kind);
  const workspace = isWorkspaceKind(kind);
  const workspaceRoot = workspace ? input.thread?.workspaceRoot : undefined;
  const files = await service.memory().read(workspaceRoot);
  const posture = workspace
    ? normalizeRunPosture(input.posture)
    : ('agent' as const);
  const proof = workspaceRoot
    ? await discoverProofCommands(workspaceRoot)
    : undefined;
  if (workspaceRoot) {
    const rules = await loadWorkspaceRules(workspaceRoot);
    files.agentsMd = rules.agentsMd;
    files.project = rules.project;
  }
  const store = await service.threads();
  const tools = createRunToolset({
    mode,
    posture,
    webSearch: input.webSearch,
    browser: input.browser,
    siblingBriefs: flags.siblingBriefs,
    hostTools: hostTools(service, store, input, workspaceRoot),
  });

  const window = await resolveContextBudget(
    input.model,
    input.provider ?? input.thread?.provider ?? 'cloud',
    input.contextWindowMode ?? input.thread?.contextWindowMode,
  );

  const stored =
    input.threadId === DRAFT_THREAD_ID
      ? null
      : await readStoredContext(service, store, input, window.budget);
  const { messages, report } = assembleContext(
    {
      tools,
      memory: files,
      snapshot: null,
      ...stored,
      envelopes: input.envelopes,
      mode: mode.name,
      posture,
      flags,
    },
    window.budget,
  );

  // A run that finished answered for its own edits. One that stopped early could not.
  const stoppedEarly =
    stored?.lastRun != null && stored.lastRun.status !== 'completed';
  const left =
    workspaceRoot && stoppedEarly && !isReadOnlyPosture(posture)
      ? carriedCheck(input.envelopes)
      : null;

  return {
    tools,
    messages,
    report: { ...report, windowSource: window.source },
    mode,
    posture,
    flags,
    ...(proof && proof.commands.length > 0 ? { proof } : {}),
    ...(left ? { carriedCheck: left } : {}),
  };
}

/** What earlier runs left on the thread: compacted turns, plan, last run, and the task record. */
async function readStoredContext(
  service: Pick<AgentService, 'runs'>,
  store: ThreadStore,
  { threadId, envelopes }: PrepareRunInput,
  budget: ContextBudget,
) {
  return {
    plan: await store.readPlan(threadId),
    snapshot: await store.readSnapshot(threadId),
    carriedRecord: await prepareCarriedRecord({
      records: await store.readTaskRecords(threadId),
      envelopes,
      tokens: budget.recordCardTokens,
      putBlob: (text) => store.putBlob(threadId, text),
    }),
    lastRun: await readSettledLastRun(service, store, threadId),
  };
}

/** The tools that need the host's state: plan, thread search and reading, memory. */
function hostTools(
  service: Pick<AgentService, 'runs' | 'memory'>,
  store: ThreadStore,
  input: PrepareRunInput,
  workspaceRoot: string | undefined,
): Tool[] {
  const { threadId } = input;
  const files = input.envelopes.flatMap((envelope) =>
    uploads(envelope.attachments),
  );
  const memory = service.memory();
  const planTools =
    threadId === DRAFT_THREAD_ID
      ? []
      : createPlanTools({
          read: () => store.readPlan(threadId),
          write: async (next) => {
            const saved = await store.writePlan(threadId, next);
            input.onPlanUpdated?.({ plan: saved });
            return saved;
          },
        });
  return [
    ...planTools,
    ...(files.length > 0
      ? [
          createReadAttachmentTool({
            files,
            read: (sha256) => store.readBlobText(threadId, sha256),
          }),
        ]
      : []),
    createSessionSearchTool(async (query, limit) =>
      store.searchMessages(query, { excludeThreadId: threadId, limit }),
    ),
    createReadThreadTool({
      read: (id) => readThreadSource(service, store, id),
      currentThreadId: threadId,
    }),
    createMemoryTool({
      read: () => memory.read(workspaceRoot),
      apply: async (op) => {
        const applied = await memory.apply(op, workspaceRoot);
        input.onMemoryUpdated?.({
          opId: applied.id,
          target: applied.target,
          action: applied.action,
        });
        return applied;
      },
      stage: (op) => memory.stage(op, workspaceRoot),
      source: () => ({ threadId, seq: input.lastUserSeq }),
    }),
  ];
}

/**
 * The thread's last settled run. While a run is live, its lastRun is only the
 * "interrupted" marker written at start, so it is not reported.
 */
export async function readSettledLastRun(
  service: Pick<AgentService, 'runs'>,
  store: ThreadStore,
  threadId: string,
): Promise<ThreadLastRun | null> {
  const lastRun = await store.readLastRun(threadId);
  return lastRun && !service.runs.isActive(lastRun.runId) ? lastRun : null;
}
