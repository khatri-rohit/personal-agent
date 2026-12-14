/** Trace harness policy decisions for eval and review readers. */
import type { TraceEvent } from '@agent/agent-models';

type PolicyDecision = Extract<TraceEvent, { type: 'policy_decision' }>;

export function tracePolicyDecision(
  s: { runId: string; iterations: number; trace: (event: TraceEvent) => void },
  kind: PolicyDecision['kind'],
  ids: string[],
  reason?: string,
  inputs?: PolicyDecision['inputs'],
): void {
  s.trace({
    type: 'policy_decision',
    runId: s.runId,
    iteration: s.iterations,
    kind,
    ids,
    ...(reason ? { reason } : {}),
    ...(inputs ? { inputs } : {}),
  });
}
