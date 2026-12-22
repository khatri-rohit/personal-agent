/** The reasoning effort of each model call: System 1's route, held up while the run is stuck, one rung higher after trouble. */
import { EFFORT_IDLE_FLOOR_STEPS, type TraceEvent } from '@agent/agent-models';

import { originOf } from '../context/message-origin';
import { escalationStep, type EffortSignals } from '../policy';
import { createEffortRouter, type EffortDecision } from '../system1/effort';
import { buildEffortState } from '../system1/state';
import type { TraitsOf } from '../tools/traits';
import type { RunState } from './run-state';
import { throwIfAborted } from './timeout';
import { traceStep, tracePolicyDecision } from './trace-step';

const WRITING_EFFECTS = ['change', 'command', 'subagent', 'act'];

export type StepEffort = {
  /** The effort the call runs at, for the request row. */
  effort?: string;
  /** Set when the call must ask for it: the routed rung, or the one above the baseline after trouble. */
  override?: string;
};

export class EffortControl {
  private readonly router = createEffortRouter();
  /** What the trace showed since the last model call. */
  private seen = { toolError: false, wrote: false, nudged: false };
  private idleFloor = false;
  private escalatedAt: number | null = null;

  constructor(private readonly traitsOf: TraitsOf) {}

  /** Every trace row of the run passes here before it is written. */
  observe(event: TraceEvent): void {
    if (event.type === 'tool_error') this.seen.toolError = true;
    else if (event.type === 'budget_warning') this.seen.nudged = true;
    else if (
      event.type === 'tool_start' &&
      WRITING_EFFECTS.includes(this.traitsOf(event.toolName)?.effect ?? '')
    )
      this.seen.wrote = true;
  }

  /** Whether a budget warning came since the last model call. */
  get nudged(): boolean {
    return this.seen.nudged;
  }

  /** Decide the effort of the call about to be sent, and start watching for the next one. */
  async next(s: RunState): Promise<StepEffort> {
    const { config, signal } = s;
    const { toolError, wrote, nudged } = this.seen;
    this.seen = { toolError: false, wrote: false, nudged: false };
    const messages = s.prompt.list;
    const newest = originOf(messages[messages.length - 1]);
    const signals: EffortSignals = {
      iteration: s.iterations,
      steering: nudged || newest === 'user' || newest === 'note',
      toolError,
      wrote,
      idleSteps: s.task.stepsSinceEvidence,
    };
    this.traceIdleFloor(s, signals.idleSteps);

    const decidedAt = s.iterations;
    const decision = await this.router.decide({
      policy: config.effortPolicy,
      system1: config.system1,
      signals,
      state: () =>
        buildEffortState({
          messages,
          runStart: s.prompt.runStart,
          signals,
          ...(s.limits.maxIterations !== undefined
            ? { maxIterations: s.limits.maxIterations }
            : {}),
          mode: config.mode,
        }),
      ...(signal ? { signal } : {}),
      onTrace: (late) =>
        s.trace({
          type: 'system1_decision',
          runId: s.runId,
          iteration: decidedAt,
          decision: late,
        }),
    });
    throwIfAborted(signal);
    if (decision.trace)
      traceStep(s, { type: 'system1_decision', decision: decision.trace });

    const override = this.escalate(s, decision, { toolError, nudged });
    const effort = override ?? decision.wire;
    return {
      ...(effort !== undefined ? { effort } : {}),
      ...(override !== undefined ? { override } : {}),
    };
  }

  private traceIdleFloor(s: RunState, idleSteps: number): void {
    if (!s.config.system1 || !s.config.effortPolicy?.ladder) return;
    const holding = idleSteps >= EFFORT_IDLE_FLOOR_STEPS;
    if (holding === this.idleFloor) return;
    this.idleFloor = holding;
    tracePolicyDecision(
      s,
      'effort',
      [holding ? 'effort_floor:no_progress' : 'effort_floor:released'],
      holding
        ? 'no new evidence for several steps: effort held at the baseline'
        : 'new evidence: effort may follow System 1 again',
      { idleSteps },
    );
  }

  /** The effort to ask for: the routed one, or one rung above the baseline from trouble until new evidence. */
  private escalate(
    s: RunState,
    decision: EffortDecision,
    trouble: { toolError: boolean; nudged: boolean },
  ): string | undefined {
    const routed = decision.applied ? decision.wire : undefined;
    const ladder = s.config.effortPolicy?.ladder;
    const base = s.config.effortPolicy?.baselineIndex;
    if (!s.flags.effortEscalation || !ladder || base === undefined || base < 0)
      return routed;
    const from = ladder[base];
    const up = ladder[base + 1];
    if (!from || !up) return routed;
    const step = escalationStep({
      escalatedAt: this.escalatedAt,
      evidenceCount: s.task.evidenceCount,
      trouble: trouble.toolError || trouble.nudged,
    });
    this.escalatedAt = step.escalatedAt;
    if (step.change === 'release') {
      tracePolicyDecision(
        s,
        'effort',
        ['escalation:released'],
        'new evidence after the escalation: back to the routed effort',
        { evidence: s.task.evidenceCount },
      );
    }
    if (step.change === 'escalate') {
      traceStep(s, {
        type: 'effort_escalated',
        from: from.wire,
        to: up.wire,
        reason: trouble.toolError ? 'tool_error' : 'steering',
      });
    }
    if (this.escalatedAt === null) return routed;
    const routedIndex =
      routed === undefined
        ? -1
        : ladder.findIndex((rung) => rung.wire === routed);
    return routedIndex > base + 1 ? routed : up.wire;
  }
}
