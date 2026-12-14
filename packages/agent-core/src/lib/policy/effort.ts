/**
 * Effort floor and escalation from harness signals.
 */

import { EFFORT_IDLE_FLOOR_STEPS } from '@agent/agent-models';

export type EffortSignals = {
  iteration: number;
  steering: boolean;
  toolError: boolean;
  wrote: boolean;
  idleSteps: number;
};

export type EffortFloorReason =
  | 'first_turn'
  | 'tool_error'
  | 'write_or_exec'
  | 'steering'
  | 'no_progress'
  | 'none';


export function effortFloor(
  signals: EffortSignals,
  baselineIndex: number,
): { index: number; reason: EffortFloorReason } {
  if (signals.iteration <= 1) return { index: baselineIndex, reason: 'first_turn' };
  if (signals.toolError) return { index: baselineIndex, reason: 'tool_error' };
  if (signals.wrote) return { index: baselineIndex, reason: 'write_or_exec' };
  if (signals.steering) return { index: baselineIndex, reason: 'steering' };
  if (signals.idleSteps >= EFFORT_IDLE_FLOOR_STEPS) return { index: baselineIndex, reason: 'no_progress' };
  return { index: 0, reason: 'none' };
}


export function isSteadyFloor(reason: EffortFloorReason): boolean {
  return reason === 'none' || reason === 'no_progress';
}


export function escalationStep(input: {
  escalatedAt: number | null;
  evidenceCount: number;
  
  trouble: boolean;
}): { escalatedAt: number | null; change: 'escalate' | 'release' | null } {
  const { escalatedAt, evidenceCount, trouble } = input;
  if (escalatedAt !== null && evidenceCount > escalatedAt) {
    return trouble ? { escalatedAt: evidenceCount, change: null } : { escalatedAt: null, change: 'release' };
  }
  if (escalatedAt === null && trouble) return { escalatedAt: evidenceCount, change: 'escalate' };
  return { escalatedAt, change: null };
}
