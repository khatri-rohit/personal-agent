/** Trace rows of the current step: every row names the run and the iteration it belongs to. */
import type { TraceEvent } from '@agent/agent-models';

type StepView = {
  runId: string;
  iterations: number;
  trace: (event: TraceEvent) => void;
};

/** The rows that name a step, without the stamp `traceStep` puts on them. */
type StepEvent<E = TraceEvent> = E extends TraceEvent
  ? 'iteration' extends keyof E
    ? Omit<E, 'runId' | 'iteration'>
    : never
  : never;

/** Write one row, stamped with the run and the step. */
export function traceStep(s: StepView, event: StepEvent): void {
  const { type, ...fields } = event;
  s.trace({
    type,
    runId: s.runId,
    iteration: s.iterations,
    ...fields,
  } as TraceEvent);
}

type PolicyDecision = Extract<TraceEvent, { type: 'policy_decision' }>;

/** A harness decision, for the eval and review readers. */
export function tracePolicyDecision(
  s: StepView,
  kind: PolicyDecision['kind'],
  ids: string[],
  reason?: string,
  inputs?: PolicyDecision['inputs'],
): void {
  traceStep(s, {
    type: 'policy_decision',
    kind,
    ids,
    ...(reason ? { reason } : {}),
    ...(inputs ? { inputs } : {}),
  });
}
