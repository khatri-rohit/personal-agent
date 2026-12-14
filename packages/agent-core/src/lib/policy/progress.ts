/**
 * Progress marks and pacing scope for long research runs.
 */

import { CLASS_PACE_TOKENS, PROGRESS_MARKS, type RunPosture, type TaskClass } from '@agent/agent-models';


export function progressScope(input: {
  capped: boolean;
  depth: number;
  posture: RunPosture;
  canEdit: boolean;
}): { stall: boolean; gate: boolean } {
  const stall = input.capped && input.depth === 0;
  return { stall, gate: stall && input.posture === 'agent' && input.canEdit };
}


export function classPace(taskClass: TaskClass, ceiling: number): number {
  return Math.min(ceiling, CLASS_PACE_TOKENS[taskClass]);
}


export function progressMarks(
  pace: number,
  ceiling: number,
  conserving: boolean,
): { stall: number; gate: number } {
  const marks = conserving ? PROGRESS_MARKS.conserve : PROGRESS_MARKS;
  return {
    stall: Math.min(pace * marks.stallRatio, marks.stallMaxTokens),
    gate: Math.min(ceiling * marks.gateRatio, marks.gateMaxTokens),
  };
}

/** What counts as evidence, in the words the card and refusals use. */
export const EVIDENCE_WORDS = 'an edit, a passing check, a recorded finding or a sub-agent report';
