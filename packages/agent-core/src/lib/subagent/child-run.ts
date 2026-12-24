/** A child run from start to report: run it, bill it, follow it, and hand its result to the parent. */
import {
  addCost,
  addKnown,
  CHILD_RUN,
  emptyRunUsage,
  lastRunFrom,
  totalRunUsage,
  type RunUsage,
  type SubagentReport,
  type SubagentReportStatus,
  type SubagentResult,
  type SubagentStatus,
  type TaskFinding,
} from '@agent/agent-models';

import type { RunLoopResult, SubagentParent } from '../loop/types';
import { usageDelta } from '../policy';
import type { RunManager } from '../run/run-manager';
import type { RunClaim } from '../run/types';
import type { ToolRegistry } from '../tools/types';
import {
  ChildRefused,
  type ChildAllocation,
  type ChildOpening,
  type ChildRequest,
} from './child-setup';
import type { SubagentHost } from './host';
import {
  mergeReportFindings,
  renderDigest,
  renderReport,
  reportStatusOf,
} from './report';

const PROGRESS_INTERVAL_MS = 1_000;
const FALLBACK_SUMMARY_MAX_CHARS = 1_500;
/** The parent waits for the child itself, so its handle need not outlive it by much. */
const CHILD_HANDLE_RETAIN_MS = 1_000;

type PreparedChild = ChildOpening & {
  threadId: string;
  tools: ToolRegistry;
  report: () => SubagentReport | undefined;
  allocation: ChildAllocation;
};

export async function runChild(
  deps: { runManager: RunManager; host: SubagentHost },
  request: ChildRequest,
  child: PreparedChild,
): Promise<SubagentResult> {
  const { runManager, host } = deps;
  const { spec, parent, profile, subRunId } = request;
  const { threadId } = child;

  const claimed = runManager.claim(threadId, subRunId);
  if (!claimed.ok)
    throw new ChildRefused(
      `Sub-agent ${threadId} is still running. Wait for its report or start a new one.`,
      threadId,
    );
  try {
    await startChild(host, request, child, claimed.claim);
  } catch (error) {
    claimed.claim.release();
    throw error;
  }
  parent.emit?.({
    type: 'subrun.started',
    runId: parent.runId,
    subRunId,
    parentRunId: parent.runId,
    subThreadId: threadId,
    profile: profile.name,
    task: spec.objective,
  });

  const charge = childBill(parent);
  const following = followChild(runManager, parent, subRunId, charge);
  const { result, outcome } = await runManager.wait(subRunId);
  following?.unsubscribe();
  const status: SubagentStatus =
    parent.signal.aborted || outcome === 'cancelled'
      ? 'cancelled'
      : result.status;
  return settleChild(host, request, child, { result, status, charge });
}

async function startChild(
  host: SubagentHost,
  { parent, profile, subRunId }: ChildRequest,
  child: PreparedChild,
  claim: RunClaim,
): Promise<void> {
  const { threadId, messages, tools, contextBudget, allocation } = child;
  if (!(await claim.ready))
    throw new ChildRefused(
      `Sub-agent ${threadId} is still stopping. Try again shortly.`,
      threadId,
    );

  const opening = messages[messages.length - 1];
  if (opening?.role === 'user' && typeof opening.content === 'string') {
    await host.append({
      threadId,
      runId: subRunId,
      record: { role: 'user', content: opening.content },
    });
  }
  const modelCall = await host.modelCall(parent.model, profile.thinking, threadId);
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
  const trace = host.trace(threadId);
  claim.start(
    {
      model: parent.model,
      ...(parent.provider ? { provider: parent.provider } : {}),
      ...(parent.price ? { price: parent.price } : {}),
      mode: 'workspace',
      posture: parent.posture,
      messages,
      tools,
      modelCall,
      limits: {
        maxIterations: allocation.maxIterations,
        maxToolCalls: allocation.maxToolCalls,
        maxRepeatedToolCalls: CHILD_RUN.maxRepeatedToolCalls,
        toolTimeoutMs: CHILD_RUN.toolTimeoutMs,
        maxWallMs: profile.limits.maxWallMs,
        maxPromptTokens: allocation.maxPromptTokens,
      },
      contextBudget,
      flags: parent.flags,
      ...(parent.workspaceRoot ? { workspaceRoot: parent.workspaceRoot } : {}),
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
      ...(trace ? { trace } : {}),
      depth: parent.depth + 1,
      parentRunId: parent.runId,
      ...(parent.capacity ? { capacity: parent.capacity } : {}),
      ...(profile.context === 'fork' ? { webTrust: parent.webTrust() } : {}),
    },
    { parentSignal: parent.signal, retainMs: CHILD_HANDLE_RETAIN_MS },
  );
}

/** Bills the parent for what the child used since the last bill. */
function childBill(parent: SubagentParent): (usage: RunUsage) => void {
  const charged = emptyRunUsage().own;
  return (usage) => {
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
    if (delta.cachedTokens !== undefined)
      charged.cachedTokens = addKnown(charged.cachedTokens, delta.cachedTokens);
    if (delta.cost) charged.cost = addCost(charged.cost, delta.cost);
  };
}

/** Bill each turn as it ends, and show the parent's viewers the child's progress. */
function followChild(
  runManager: RunManager,
  parent: SubagentParent,
  subRunId: string,
  charge: (usage: RunUsage) => void,
): ReturnType<RunManager['subscribe']> {
  let toolCalls = 0;
  let lastSent = 0;
  return runManager.subscribe(subRunId, 0, (event) => {
    if (event.type === 'turn.completed') {
      if (event.runUsage) charge(event.runUsage);
      return;
    }
    if (event.type !== 'tool.completed') return;
    toolCalls += 1;
    const now = Date.now();
    if (now - lastSent < PROGRESS_INTERVAL_MS) return;
    lastSent = now;
    parent.emit?.({
      type: 'subrun.progress',
      runId: parent.runId,
      subRunId,
      toolCalls,
      ...(event.toolName ? { lastTool: event.toolName } : {}),
    });
  });
}

/** The child's report with what it recorded merged in, and the status the parent sees. */
function finalReport(
  { parent, profile }: ChildRequest,
  report: SubagentReport | undefined,
  result: RunLoopResult,
  status: SubagentStatus,
): { report?: SubagentReport; reportStatus?: SubagentReportStatus } {
  if (!profile.report) return {};
  const merged = mergeReportFindings(
    report,
    result.task?.evidence.findings ?? [],
    result.content.trim().slice(0, FALLBACK_SUMMARY_MAX_CHARS),
  );
  const { childStatusAtLimit } = parent.flags;
  const reportStatus = reportStatusOf(
    status,
    result.limitReason,
    merged,
    !childStatusAtLimit,
  );
  if (!merged) return { reportStatus };
  return {
    report: childStatusAtLimit ? { ...merged, status: reportStatus } : merged,
    reportStatus,
  };
}

async function settleChild(
  host: SubagentHost,
  request: ChildRequest,
  child: PreparedChild,
  end: {
    result: RunLoopResult;
    status: SubagentStatus;
    charge: (usage: RunUsage) => void;
  },
): Promise<SubagentResult> {
  const { parent, profile, subRunId } = request;
  const { threadId } = child;
  const { result, status, charge } = end;
  const { limitReason, iterations, toolCalls, usage } = result;
  const { report, reportStatus } = finalReport(
    request,
    child.report(),
    result,
    status,
  );
  const body = report
    ? renderReport(report)
    : result.content.trim() || '(no answer)';

  let reportSha: string | undefined;
  try {
    reportSha = await host.putBlob(
      parent.threadId,
      report ? `${body}\n\n${JSON.stringify(report, null, 2)}` : body,
    );
  } catch {
    /* the digest then says the full report was not stored */
  }
  const findings: TaskFinding[] = (report?.findings ?? [])
    .filter((finding) => finding.evidence)
    .map((finding) => ({
      claim: finding.claim,
      evidence: finding.evidence!,
      verification: finding.verification ?? 'skipped',
      iteration: 0,
    }));
  const openQuestions = report?.openQuestions ?? [];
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
      : `Run ${status}${limitReason ? ` (${limitReason})` : ''}.\n`;
  const digest = renderDigest(report ?? body, reportSha, prefix);

  charge(usage);
  host.trace(threadId)?.({
    type: 'child_finish',
    runId: subRunId,
    parentRunId: parent.runId,
    profile: profile.name,
    status,
    ...(reportStatus ? { reportStatus } : {}),
    toolCalls,
    promptTokens: totalRunUsage(usage).promptTokens,
    findings: findings.length,
  });
  try {
    await host.writeLastRun(
      threadId,
      lastRunFrom({
        runId: subRunId,
        outcome: status,
        iterations,
        toolCalls,
        ...(limitReason ? { limitReason } : {}),
      }),
    );
  } catch {
    /* the child's result still reaches the parent */
  }

  parent.emit?.({
    type: 'subrun.settled',
    runId: parent.runId,
    subRunId,
    parentRunId: parent.runId,
    subThreadId: threadId,
    status,
    iterations,
    toolCalls,
    summary: body.slice(0, 2_000),
    usage,
    ...(limitReason ? { limitReason } : {}),
  });
  return {
    subRunId,
    subThreadId: threadId,
    profile: profile.name,
    status,
    digest,
    iterations,
    toolCalls,
    usage,
    ...(reportSha ? { reportSha } : {}),
    ...(limitReason ? { limitReason } : {}),
    ...(reportStatus ? { reportStatus } : {}),
    ...(findings.length ? { findings } : {}),
    ...(openQuestions.length ? { openQuestions } : {}),
  };
}
