/** Sub-agent runs: who may start, how many at once, and the steps from a brief to a report. */
import { randomUUID } from 'node:crypto';

import {
  emptyRunUsage,
  type SubagentResult,
  type SubagentSpec,
  type SubagentStatus,
} from '@agent/agent-models';

import { getSubagentProfile } from '../agents/profiles';
import { MAX_CONCURRENT_SUBAGENTS } from '../agents/types';
import type { SubagentParent, SubagentSpawner } from '../loop/types';
import { normalizeScopePaths, overlappingPath } from '../policy';
import type { RunManager } from '../run/run-manager';
import { errorText } from '../shared/text';
import { runChild } from './child-run';
import {
  allocateChild,
  checkAffordable,
  childEffort,
  childOpening,
  ChildRefused,
  childThread,
  childTools,
  type ChildRequest,
} from './child-setup';
import { traceDelegation, type SubagentHost } from './host';
import { ParentDesk } from './parent-desk';
import { renderDigest } from './report';

export type { SubagentHost } from './host';

type RunnerDeps = { runManager: RunManager; host: SubagentHost };

/** A brief that passed the door checks. */
type Brief = Omit<ChildRequest, 'subRunId' | 'model'>;

/** Spawner wired to RunManager + host persistence; enforces concurrency and overlap rules. */
export function createSubagentRunner(
  deps: RunnerDeps & { maxConcurrent?: number },
): SubagentSpawner {
  const desks = new Map<string, ParentDesk>();

  return async (spec, parent) => {
    const profile = getSubagentProfile(spec.profile);
    if (!profile)
      return notRun(spec, 'error', `Unknown profile "${spec.profile}".`);
    if (parent.depth >= 1)
      return notRun(
        spec,
        'error',
        'Sub-agents cannot delegate. Do the task yourself.',
      );
    if (parent.signal.aborted)
      return notRun(spec, 'cancelled', 'Parent run was cancelled.');

    let desk = desks.get(parent.runId);
    if (!desk) {
      desk = new ParentDesk(deps.maxConcurrent ?? MAX_CONCURRENT_SUBAGENTS);
      desks.set(parent.runId, desk);
    }
    const key = [
      parent.runId,
      spec.profile,
      spec.objective,
      spec.scope,
      spec.resume ?? '',
    ].join('\u0000');
    const running = desk.running(key);
    if (running) return running;

    const paths = normalizeScopePaths(spec.paths);
    const refused = checkOverlap(desk, spec, parent, paths);
    if (refused) return refused;

    const brief: Brief = {
      spec,
      parent,
      profile,
      siblings: parent.flags.siblingBriefs ? desk.siblings() : [],
    };
    try {
      return await desk.track(
        key,
        { objective: spec.objective, paths },
        inSlot(desk, brief, deps),
      );
    } finally {
      if (desk.empty) desks.delete(parent.runId);
    }
  };
}

/**
 * Two children on the same files do the same work twice. With sibling
 * briefs the new child is told what its siblings cover; without them the
 * brief is refused, which this returns.
 */
function checkOverlap(
  desk: ParentDesk,
  spec: SubagentSpec,
  parent: SubagentParent,
  paths: string[],
): SubagentResult | null {
  if (parent.flags.siblingBriefs) {
    for (const sibling of desk.siblings()) {
      const path = overlappingPath(paths, sibling.paths);
      if (!path) continue;
      traceDelegation(
        parent,
        `delegate_overlap_noted:${path}`,
        'brief overlaps a running sub-agent; started with the sibling named in its brief',
        { path },
      );
    }
    return null;
  }
  const overlap = desk.overlap(paths);
  if (!overlap) return null;
  const { path, objective } = overlap;
  traceDelegation(
    parent,
    `delegate_overlap:${path}`,
    'brief overlaps a running sub-agent',
    { path },
  );
  return notRun(
    spec,
    'error',
    `Not started: ${path} is already covered by a running sub-agent ("${objective.slice(0, 80)}"). Wait for its report, or delegate a scope it does not cover.`,
  );
}

/** Wait for a slot, then run the child. Whatever goes wrong comes back as a result the parent can read. */
async function inSlot(
  desk: ParentDesk,
  brief: Brief,
  deps: RunnerDeps,
): Promise<SubagentResult> {
  const { spec, parent } = brief;
  try {
    await desk.slots.acquire(parent.signal);
  } catch {
    return notRun(spec, 'cancelled', 'Parent run was cancelled.');
  }
  try {
    return await delegateBrief(desk, brief, deps);
  } catch (error) {
    if (error instanceof ChildRefused)
      return notRun(spec, 'error', error.message, error.threadId);
    return notRun(spec, 'error', `Sub-agent failed: ${errorText(error)}`);
  } finally {
    desk.slots.release();
  }
}

/** From a brief to a report. Each step before the run may refuse (`ChildRefused`). */
async function delegateBrief(
  desk: ParentDesk,
  brief: Brief,
  deps: RunnerDeps,
): Promise<SubagentResult> {
  const { host } = deps;
  const { parent, profile } = brief;
  const subRunId = randomUUID();
  const request: ChildRequest = {
    ...brief,
    subRunId,
    // Asked now, not when the brief came in: the account's capacity may have changed in the queue.
    model: host.modelFor(profile.modelRole, parent.model),
  };
  const { tools, report } = childTools(request);
  const thoroughness = childEffort(request);
  checkAffordable(
    request,
    allocateChild(request, thoroughness, desk.promisedTokens),
  );

  const { threadId, history } = await childThread(request, host);
  const opening = await childOpening(request, host, {
    threadId,
    history,
    tools,
    thoroughness,
  });

  // Siblings may have been granted tokens while this one was set up: allocate from what is left now.
  const promised = desk.promisedTokens;
  const allocation = allocateChild(request, thoroughness, promised, threadId);
  host.trace(threadId)?.({
    type: 'child_budget',
    runId: subRunId,
    parentRunId: parent.runId,
    profile: profile.name,
    ...(thoroughness ? { thoroughness } : {}),
    ...allocation,
    ...(parent.remainingPromptTokens !== undefined
      ? {
          parentRemaining: Math.max(0, parent.remainingPromptTokens - promised),
        }
      : {}),
  });
  desk.promisedTokens += allocation.maxPromptTokens;
  try {
    return await runChild(deps, request, {
      ...opening,
      threadId,
      tools,
      report,
      allocation,
    });
  } finally {
    desk.promisedTokens -= allocation.maxPromptTokens;
  }
}

/** The result of a brief that never became a run. */
function notRun(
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
