/**
 * Child-thread sub-agent runs: spawn, resume, budgets, and parent-facing reports.
 */

import { randomUUID } from 'node:crypto';
import type { ChatCompletionMessageParam } from 'openai/resources/chat/completions';

import {
  BRIEF_USER_REQUEST_MAX_CHARS,
  CHILD_RUN,
  childAllocation,
  compactionMarks,
  DEFAULT_CONTEXT_BUDGET,
  emptyRunUsage,
  totalRunUsage,
  lastRunFrom,
  type ContextBudget,
  type LedgerAppendMeta,
  type LedgerRecord,
  type ModelRole,
  type RunUsage,
  type SubagentReport,
  type SubagentResult,
  type SubagentSpec,
  type SubagentReportStatus,
  type SubagentStatus,
  type TaskFinding,
  type ThreadLastRun,
  type TraceEvent,
} from '@agent/agent-models';

import type {
  ModelCallFn,
  SubagentParent,
  SubagentSpawner,
} from '../loop/types';
import { manageWorkingSet } from '../context/residency';
import { estimatePromptTokens } from '../model/estimate-prompt-tokens';
import type { RunManager } from '../run/run-manager';
import { getSkill } from '../tools/skills/catalog';
import { traitsResolver } from '../tools/traits';
import type { ToolRegistry } from '../tools/types';
import { createToolRegistry, listTools } from '../tools/registry';
import {
  buildAdvisorQuestion,
  buildBrief,
  buildSubagentPrompt,
  childSkills,
  createReportTool,
  renderDigest,
  mergeReportFindings,
  renderReport,
  type SiblingBrief,
} from './prompt';
import {
  earnedThoroughness,
  normalizeScopePaths,
  overlappingPath,
  usageDelta,
} from '../policy';
import { getSubagentProfile } from './profiles';
import {
  CHILD_STRIPPED_TOOLS,
  MAX_CONCURRENT_SUBAGENTS,
  type SubagentProfile,
} from './types';

export type SubagentHost = {
  createThread(input: {
    title: string;
    model: string;
    workspaceRoot?: string;
    parentThreadId: string;
    parentRunId: string;
    profile: string;
  }): Promise<{ id: string }>;
  childInfo(
    threadId: string,
  ): { parentThreadId?: string; profile?: string } | undefined;
  loadMessages(threadId: string): Promise<ChatCompletionMessageParam[]>;
  append(input: {
    threadId: string;
    runId: string;
    record: LedgerRecord;
    meta?: LedgerAppendMeta;
  }): Promise<void>;
  putBlob(threadId: string, text: string): Promise<string>;
  readBlob(
    threadId: string,
    sha256: string,
    offset?: number,
    length?: number,
  ): Promise<string>;
  writeLastRun(threadId: string, lastRun: ThreadLastRun): Promise<void>;
  modelFor(role: ModelRole, parentModel: string): string;
  modelCall(
    model: string,
    thinking: SubagentProfile['thinking'],
  ): Promise<ModelCallFn>;
  contextBudget(model: string): Promise<ContextBudget>;
  agentsMd(workspaceRoot: string): Promise<string>;
  trace(threadId: string): ((event: TraceEvent) => void) | undefined;
};

const PROGRESS_INTERVAL_MS = 1_000;

const FALLBACK_SUMMARY_MAX_CHARS = 1_500;

/** Map child stop reason + report tool output to the parent-facing status. */
export function reportStatusOf(
  status: SubagentStatus,
  limitReason: string | undefined,
  report: SubagentReport | undefined,
  openQuestionsArePartial = true,
): SubagentReportStatus {
  if (status !== 'completed' || limitReason || !report) return 'partial';
  if (report.status === 'blocked') return 'blocked';
  if (report.status === 'partial') return 'partial';
  if (openQuestionsArePartial && (report.openQuestions?.length ?? 0) > 0)
    return 'partial';
  return 'done';
}

const RESUME_KEEP_STEPS = DEFAULT_CONTEXT_BUDGET.inRunKeepToolResults;

async function boundResumedHistory(
  messages: ChatCompletionMessageParam[],
  budget: ContextBudget,
  tools: ToolRegistry,
  putBlob: (text: string) => Promise<string>,
  parent: SubagentParent,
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
    messages,
    1,
    { ...budget, inRunKeepToolResults: RESUME_KEEP_STEPS },
    [],
    putBlob,
    traitsResolver((name) => tools.byName.get(name)?.traits),
    {
      iteration: steps,
      callIteration: (id) => stepOf.get(id),
      lastTouch: () => undefined,
      isUnchecked: () => false,
    },
    { marks: { high: mark, low: mark } },
  );
  parent.trace?.({
    type: 'policy_decision',
    runId: parent.runId,
    iteration: parent.iteration?.() ?? 0,
    kind: 'delegation',
    ids: ['resume_bounded'],
    reason:
      'resumed sub-agent history over the compaction mark; older results replayed as cards',
    inputs: {
      beforeTokens: before,
      afterTokens: estimatePromptTokens(messages),
      evicted: evicted?.evicted ?? 0,
      mark,
    },
  });
}

function clampTitle(text: string): string {
  const words = text.trim().split(/\s+/).filter(Boolean).slice(0, 7);
  return words.length ? words.join(' ') : 'Sub-agent';
}

class Slots {
  private active = 0;
  private queue: (() => void)[] = [];
  constructor(private readonly max: number) {}
  async acquire(signal: AbortSignal): Promise<void> {
    if (this.active < this.max) {
      this.active += 1;
      return;
    }
    await new Promise<void>((resolve, reject) => {
      const grant = () => {
        signal.removeEventListener('abort', onAbort);
        this.active += 1;
        resolve();
      };

      const onAbort = () => {
        const index = this.queue.indexOf(grant);
        if (index >= 0) this.queue.splice(index, 1);
        reject(new Error('Run cancelled'));
      };
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });
      this.queue.push(grant);
    });
  }
  release(): void {
    this.active -= 1;
    this.queue.shift()?.();
  }
  get idle(): boolean {
    return this.active === 0 && this.queue.length === 0;
  }
}

/** Spawner wired to RunManager + host persistence; enforces concurrency and overlap rules. */
export function createSubagentRunner(deps: {
  runManager: RunManager;
  host: SubagentHost;
  maxConcurrent?: number;
}): SubagentSpawner {
  const slots = new Map<string, Slots>();
  const inflight = new Map<string, Promise<SubagentResult>>();

  const activePaths = new Map<string, Map<string, string[]>>();

  const activeBriefs = new Map<string, Map<string, SiblingBrief>>();

  const reserved = new Map<string, number>();

  function failure(
    spec: SubagentSpec,
    status: SubagentStatus,
    message: string,
    subThreadId = '',
  ): SubagentResult {
    return {
      subRunId: randomUUID(),
      subThreadId,
      profile: spec.profile,
      status,
      digest: renderDigest(message, undefined),
      iterations: 0,
      toolCalls: 0,
      usage: emptyRunUsage(),
    };
  }

  async function run(
    spec: SubagentSpec,
    parent: SubagentParent,
    profile: SubagentProfile,

    siblings: SiblingBrief[] = [],
  ): Promise<SubagentResult> {
    const { host, runManager } = deps;
    const model = host.modelFor(profile.modelRole, parent.model);
    const subRunId = randomUUID();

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
    const tools = createToolRegistry(
      [...listTools(), ...reportTool],
      [...allowed, ...reportTool.map((tool) => tool.definition.function.name)],
      parent.posture,
    );

    const earned = earnedThoroughness(
      spec.thoroughness,
      profile.defaultThoroughness,
      Boolean(spec.resume),
    );
    const thoroughness = earned.thoroughness;
    if (earned.capped) {
      parent.trace?.({
        type: 'policy_decision',
        runId: parent.runId,
        iteration: parent.iteration?.() ?? 0,
        kind: 'delegation',
        ids: ['effort_capped:thorough'],
        reason: 'thorough is granted only when resuming a sub-agent',
        inputs: {
          requested: spec.thoroughness ?? profile.defaultThoroughness ?? 'none',
          granted: 'medium',
        },
      });
    }
    const allocate = () =>
      childAllocation({
        profile: profile.limits,
        ...(thoroughness ? { thoroughness } : {}),
        ...(parent.remainingPromptTokens !== undefined
          ? { parentRemaining: parent.remainingPromptTokens }
          : {}),
        promised: reserved.get(parent.runId) ?? 0,
      });
    if (!allocate()) {
      return failure(
        spec,
        'error',
        'No run budget left for a sub-agent. Finish the work yourself.',
      );
    }

    const paused = parent.capacity?.pauseReason();
    if (paused) {
      return failure(
        spec,
        'error',
        `Account usage limit: ${paused}. Do not delegate now.`,
      );
    }

    if (
      profile.context === 'fork' &&
      parent.remainingPromptTokens !== undefined
    ) {
      const available = allocate()?.maxPromptTokens ?? 0;
      const needed = estimatePromptTokens(parent.forkMessages());
      if (needed > available) {
        return failure(
          spec,
          'error',
          `Not enough run budget for advisor: this conversation is ~${needed} tokens and its share is ${available}. Decide yourself.`,
        );
      }
    }

    let threadId: string;
    let history: ChatCompletionMessageParam[] = [];
    if (spec.resume) {
      const info = host.childInfo(spec.resume);
      if (info?.parentThreadId !== parent.threadId) {
        return failure(
          spec,
          'error',
          `Cannot resume ${spec.resume}: not a sub-agent of this thread.`,
        );
      }
      if (profile.context === 'fork') {
        return failure(
          spec,
          'error',
          'advisor cannot be resumed: it reads this conversation fresh each time. Ask a new question.',
        );
      }
      if (info.profile && info.profile !== profile.name) {
        return failure(
          spec,
          'error',
          `Cannot resume ${spec.resume} as ${profile.name}: it was started as ${info.profile}.`,
        );
      }
      threadId = spec.resume;
      history = await host.loadMessages(threadId);
    } else {
      threadId = (
        await host.createThread({
          title: clampTitle(spec.objective),
          model,
          ...(parent.workspaceRoot
            ? { workspaceRoot: parent.workspaceRoot }
            : {}),
          parentThreadId: parent.threadId,
          parentRunId: parent.runId,
          profile: profile.name,
        })
      ).id;
    }

    const parentMessages = parent.forkMessages();
    let messages: ChatCompletionMessageParam[];
    let contextBudget: ContextBudget;
    if (profile.context === 'fork') {
      messages = [
        ...parentMessages,
        { role: 'user', content: buildAdvisorQuestion(spec) },
      ];
      contextBudget = parent.contextBudget;
    } else {
      const agentsMd =
        profile.rules && parent.workspaceRoot
          ? await host.agentsMd(parent.workspaceRoot)
          : '';
      const bound = childSkills([
        ...profile.skills,
        ...(profile.inheritPickedSkills ? (parent.pinnedSkills ?? []) : []),
      ]);
      const childTrace = host.trace(threadId);
      for (const skill of bound) {
        const scope = getSkill(skill.name)?.scope;
        childTrace?.({
          type: 'skill_loaded',
          runId: subRunId,
          name: skill.name,
          tokens: Math.ceil(skill.body.length / 4),
          source: profile.skills.includes(skill.name) ? 'profile' : 'pick',
          ...(scope ? { scope } : {}),
        });
      }
      const system = buildSubagentPrompt({
        profile,
        toolNames: [...tools.byName.keys()],
        ...(parent.workspaceRoot
          ? { workspaceRoot: parent.workspaceRoot }
          : {}),
        agentsMd,
        skills: bound,
      });

      const userRequest =
        profile.context === 'diff' ? parent.userRequest : undefined;

      const fullRequestSha =
        userRequest &&
        userRequest.length > BRIEF_USER_REQUEST_MAX_CHARS &&
        tools.byName.has('recall')
          ? await host.putBlob(threadId, userRequest)
          : undefined;
      const brief = buildBrief(
        thoroughness ? { ...spec, thoroughness } : spec,
        userRequest,
        fullRequestSha,
        siblings,
      );
      messages = [
        { role: 'system', content: system },
        ...history,
        { role: 'user', content: brief },
      ];
      contextBudget = await host.contextBudget(model);
      if (parent.flags.resumeBudget && history.length > 0) {
        await boundResumedHistory(
          messages,
          contextBudget,
          tools,
          (text) => host.putBlob(threadId, text),
          parent,
        );
      }
    }

    const promised = reserved.get(parent.runId) ?? 0;
    const allocation = allocate();
    if (!allocation) {
      return failure(
        spec,
        'error',
        'No run budget left for a sub-agent. Finish the work yourself.',
        threadId,
      );
    }

    const granted = allocation;
    const carve = granted.maxPromptTokens;
    host.trace(threadId)?.({
      type: 'child_budget',
      runId: subRunId,
      parentRunId: parent.runId,
      profile: profile.name,
      ...(thoroughness ? { thoroughness } : {}),
      ...allocation,
      ...(parent.remainingPromptTokens !== undefined
        ? {
            parentRemaining: Math.max(
              0,
              parent.remainingPromptTokens - promised,
            ),
          }
        : {}),
    });
    reserved.set(parent.runId, promised + carve);
    try {
      return await startAndSettle(carve);
    } finally {
      const left = (reserved.get(parent.runId) ?? carve) - carve;
      if (left > 0) reserved.set(parent.runId, left);
      else reserved.delete(parent.runId);
    }

    async function startAndSettle(carve: number): Promise<SubagentResult> {
      const claimed = runManager.claim(threadId, subRunId);
      if (!claimed.ok) {
        return failure(
          spec,
          'error',
          `Sub-agent ${threadId} is still running. Wait for its report or start a new one.`,
          threadId,
        );
      }
      const { claim } = claimed;
      try {
        if (!(await claim.ready)) {
          claim.release();
          return failure(
            spec,
            'error',
            `Sub-agent ${threadId} is still stopping. Try again shortly.`,
            threadId,
          );
        }

        const opening = messages[messages.length - 1];
        if (opening?.role === 'user' && typeof opening.content === 'string') {
          await host.append({
            threadId,
            runId: subRunId,
            record: { role: 'user', content: opening.content },
          });
        }
        const modelCall = await host.modelCall(model, profile.thinking);

        await host
          .writeLastRun(
            threadId,
            lastRunFrom({
              runId: subRunId,
              outcome: 'interrupted',
              iterations: 0,
              toolCalls: 0,
            }),
          )
          .catch(() => undefined);
        claim.start(
          {
            model,
            mode: 'workspace',
            posture: parent.posture,
            messages,
            tools,
            modelCall,
            limits: {
              maxIterations: granted.maxIterations,
              maxToolCalls: granted.maxToolCalls,
              maxRepeatedToolCalls: CHILD_RUN.maxRepeatedToolCalls,
              toolTimeoutMs: CHILD_RUN.toolTimeoutMs,
              maxWallMs: profile.limits.maxWallMs,
              maxPromptTokens: carve,
            },
            contextBudget,
            flags: parent.flags,
            ...(parent.workspaceRoot
              ? { workspaceRoot: parent.workspaceRoot }
              : {}),
            putBlob: (text) => host.putBlob(threadId, text),
            ...(parent.recordCalls ? { recordCalls: true } : {}),
            readBlob: (sha, offset, length) =>
              host.readBlob(threadId, sha, offset, length),
            onMessage: async (record, meta) => {
              if (record.role === 'system') return;
              await host.append({
                threadId,
                runId: subRunId,
                record,
                ...(meta ? { meta } : {}),
              });
            },
            ...(host.trace(threadId) ? { trace: host.trace(threadId)! } : {}),
            depth: parent.depth + 1,
            parentRunId: parent.runId,
            ...(parent.capacity ? { capacity: parent.capacity } : {}),
            ...(profile.context === 'fork'
              ? { webTrust: parent.webTrust() }
              : {}),
          },
          {
            parentSignal: parent.signal,

            retainMs: 1_000,
          },
        );
      } catch (error) {
        claim.release();
        throw error;
      }

      parent.emit?.({
        type: 'subrun.started',
        runId: parent.runId,
        subRunId,
        parentRunId: parent.runId,
        subThreadId: threadId,
        profile: profile.name,
        model,
        task: spec.objective,
      });

      let toolCalls = 0;
      let lastTool: string | undefined;
      let lastSent = 0;

      const charged = emptyRunUsage().own;
      const chargeUpTo = (usage: RunUsage) => {
        const delta = usageDelta(totalRunUsage(usage), charged);
        if (
          delta.promptTokens +
            delta.completionTokens +
            delta.calls +
            delta.estimatedCalls ===
          0
        )
          return;
        parent.chargeUsage({ own: delta, children: emptyRunUsage().children });
        charged.promptTokens += delta.promptTokens;
        charged.completionTokens += delta.completionTokens;
        charged.calls += delta.calls;
        charged.estimatedCalls += delta.estimatedCalls;
      };
      const progress = runManager.subscribe(subRunId, 0, (event) => {
        if (event.type === 'turn.completed') {
          if (event.runUsage) chargeUpTo(event.runUsage);
          return;
        }
        if (event.type !== 'tool.completed') return;
        toolCalls += 1;
        lastTool = event.toolName;
        const now = Date.now();
        if (now - lastSent < PROGRESS_INTERVAL_MS) return;
        lastSent = now;
        parent.emit?.({
          type: 'subrun.progress',
          runId: parent.runId,
          subRunId,
          toolCalls,
          ...(lastTool ? { lastTool } : {}),
        });
      });

      const { result, outcome } = await runManager.wait(subRunId);
      progress?.unsubscribe();
      const status: SubagentStatus =
        parent.signal.aborted || outcome === 'cancelled'
          ? 'cancelled'
          : result.status;

      const recorded = result.task?.evidence.findings ?? [];
      const reported = profile.report
        ? mergeReportFindings(
            report,
            recorded,
            result.content.trim().slice(0, FALLBACK_SUMMARY_MAX_CHARS),
          )
        : undefined;
      const childStatusAtLimit = parent.flags.childStatusAtLimit;
      const reportStatus = profile.report
        ? reportStatusOf(
            status,
            result.limitReason,
            reported,
            !childStatusAtLimit,
          )
        : undefined;

      const merged =
        reported && childStatusAtLimit && reportStatus
          ? { ...reported, status: reportStatus }
          : reported;
      const body = merged
        ? renderReport(merged)
        : result.content.trim() || '(no answer)';

      let reportSha: string | undefined;
      try {
        reportSha = await host.putBlob(
          parent.threadId,
          merged ? `${body}\n\n${JSON.stringify(merged, null, 2)}` : body,
        );
      } catch {
        /* empty */
      }
      const findings: TaskFinding[] = (merged?.findings ?? [])
        .filter((finding) => finding.evidence)
        .map((finding) => ({
          claim: finding.claim,
          evidence: finding.evidence!,
          verification: finding.verification ?? 'skipped',
          iteration: 0,
        }));
      const openQuestions = merged?.openQuestions ?? [];
      if (findings.length > 0 || openQuestions.length > 0) {
        parent.trace?.({
          type: 'child_findings',
          runId: parent.runId,
          iteration: parent.iteration?.() ?? 0,
          subRunId,
          findings,
          openQuestions,
        });
      }
      const prefix =
        status === 'completed'
          ? ''
          : `Run ${status}${result.limitReason ? ` (${result.limitReason})` : ''}.\n`;

      const digest = renderDigest(merged ?? body, reportSha, prefix);

      chargeUpTo(result.usage);
      host.trace(threadId)?.({
        type: 'child_finish',
        runId: subRunId,
        parentRunId: parent.runId,
        profile: profile.name,
        status,
        ...(reportStatus ? { reportStatus } : {}),
        toolCalls: result.toolCalls,
        promptTokens: totalRunUsage(result.usage).promptTokens,
        findings: findings.length,
      });
      try {
        await host.writeLastRun(
          threadId,
          lastRunFrom({
            runId: subRunId,
            outcome: status,
            iterations: result.iterations,
            toolCalls: result.toolCalls,
            ...(result.limitReason ? { limitReason: result.limitReason } : {}),
          }),
        );
      } catch {
        /* empty */
      }

      parent.emit?.({
        type: 'subrun.settled',
        runId: parent.runId,
        subRunId,
        parentRunId: parent.runId,
        subThreadId: threadId,
        status,
        iterations: result.iterations,
        toolCalls: result.toolCalls,
        summary: body.slice(0, 2_000),
        usage: result.usage,
        ...(result.limitReason ? { limitReason: result.limitReason } : {}),
      });
      return {
        subRunId,
        subThreadId: threadId,
        profile: profile.name,
        status,
        digest,
        iterations: result.iterations,
        toolCalls: result.toolCalls,
        usage: result.usage,
        ...(reportSha ? { reportSha } : {}),
        ...(result.limitReason ? { limitReason: result.limitReason } : {}),
        ...(reportStatus ? { reportStatus } : {}),
        ...(findings.length ? { findings } : {}),
        ...(openQuestions.length ? { openQuestions } : {}),
      };
    }
  }

  return async (spec, parent) => {
    const profile = getSubagentProfile(spec.profile);
    if (!profile)
      return failure(spec, 'error', `Unknown profile "${spec.profile}".`);
    if (parent.depth >= 1) {
      return failure(
        spec,
        'error',
        'Sub-agents cannot delegate. Do the task yourself.',
      );
    }
    if (parent.signal.aborted)
      return failure(spec, 'cancelled', 'Parent run was cancelled.');

    const key = [
      parent.runId,
      spec.profile,
      spec.objective,
      spec.scope,
      spec.resume ?? '',
    ].join('\u0000');
    const existing = inflight.get(key);
    if (existing) return existing;

    const paths = normalizeScopePaths(spec.paths);
    const running =
      activePaths.get(parent.runId) ?? new Map<string, string[]>();

    const siblingBriefs = parent.flags.siblingBriefs;
    const siblings = siblingBriefs
      ? [...(activeBriefs.get(parent.runId)?.values() ?? [])]
      : [];
    if (siblingBriefs) {
      for (const sibling of siblings) {
        const hit = overlappingPath(paths, sibling.paths);
        if (!hit) continue;
        parent.trace?.({
          type: 'policy_decision',
          runId: parent.runId,
          iteration: parent.iteration?.() ?? 0,
          kind: 'delegation',
          ids: [`delegate_overlap_noted:${hit}`],
          reason:
            'brief overlaps a running sub-agent; started with the sibling named in its brief',
          inputs: { path: hit },
        });
      }
    }
    const briefs =
      activeBriefs.get(parent.runId) ?? new Map<string, SiblingBrief>();
    if (siblingBriefs) {
      briefs.set(key, { objective: spec.objective, paths });
      activeBriefs.set(parent.runId, briefs);
    }

    for (const [objective, covered] of siblingBriefs ? [] : running) {
      const hit = overlappingPath(paths, covered);
      if (!hit) continue;
      parent.trace?.({
        type: 'policy_decision',
        runId: parent.runId,
        iteration: parent.iteration?.() ?? 0,
        kind: 'delegation',
        ids: [`delegate_overlap:${hit}`],
        reason: 'brief overlaps a running sub-agent',
        inputs: { path: hit },
      });
      return failure(
        spec,
        'error',
        `Not started: ${hit} is already covered by a running sub-agent ("${objective.slice(0, 80)}"). Wait for its report, or delegate a scope it does not cover.`,
      );
    }
    if (paths.length > 0) {
      running.set(spec.objective, paths);
      activePaths.set(parent.runId, running);
    }

    let parentSlots = slots.get(parent.runId);
    if (!parentSlots) {
      parentSlots = new Slots(deps.maxConcurrent ?? MAX_CONCURRENT_SUBAGENTS);
      slots.set(parent.runId, parentSlots);
    }
    const slotsForRun = parentSlots;

    const promise = (async () => {
      try {
        await slotsForRun.acquire(parent.signal);
      } catch {
        return failure(spec, 'cancelled', 'Parent run was cancelled.');
      }
      try {
        return await run(spec, parent, profile, siblings);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return failure(spec, 'error', `Sub-agent failed: ${message}`);
      } finally {
        slotsForRun.release();
        if (slotsForRun.idle) slots.delete(parent.runId);
      }
    })();
    inflight.set(key, promise);
    try {
      return await promise;
    } finally {
      inflight.delete(key);
      if (siblingBriefs) {
        briefs.delete(key);
        if (briefs.size === 0) activeBriefs.delete(parent.runId);
      }
      if (paths.length > 0) {
        running.delete(spec.objective);
        if (running.size === 0) activePaths.delete(parent.runId);
      }
    }
  };
}
