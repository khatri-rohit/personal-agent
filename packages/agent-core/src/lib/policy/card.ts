/**
 * Task card items and when the state card is due for the model.
 */

import {
  CARD_MARKS,
  type RunPosture,
  type TaskClass,
  type TaskCommand,
  type TaskShape,
} from '@agent/agent-models';

export type CardFacts = {
  shape: TaskShape;
  posture: RunPosture;
  taskClass: TaskClass;
  canDelegate: boolean;
  canRecord: boolean;
  edits: number;
  unverifiedSince: number | null;
  lastCheck: TaskCommand | null;
  reviewed: boolean;
  rereadPaths: string[];
  childGaps: string[];
  serialReadTurns: number;
  stall?: { idle: number; max: number; pace: number; taskClass: TaskClass };
  nearBudget: boolean;
  proofCommand?: string;
  proofSource?: string;
};

export type CardItem =
  | { id: 'open:unchecked'; since: number; command?: string; source?: string }
  | { id: 'open:check_failed'; command: string; exitCode: number }
  | { id: 'open:review' }
  | { id: 'open:reread'; paths: string[] }
  | { id: 'open:child_gaps'; gaps: string[] }
  | { id: 'advice:serial_reads'; turns: number }
  | {
      id: 'advice:stall';
      idle: number;
      max: number;
      pace: number;
      taskClass: TaskClass;
    }
  | { id: 'advice:budget' };

export function cardItems(f: CardFacts): CardItem[] {
  const items: CardItem[] = [];
  
  
  if (f.unverifiedSince !== null) {
    items.push({
      id: 'open:unchecked',
      since: f.unverifiedSince,
      ...(f.proofCommand ? { command: f.proofCommand } : {}),
      ...(f.proofSource ? { source: f.proofSource } : {}),
    });
  }
  const lastCheck = f.lastCheck;
  if (
    lastCheck &&
    lastCheck.exitCode !== undefined &&
    lastCheck.exitCode !== 0 &&
    f.unverifiedSince === null
  ) {
    items.push({
      id: 'open:check_failed',
      command: lastCheck.command,
      exitCode: lastCheck.exitCode,
    });
  }
  
  if (
    f.posture === 'agent' &&
    f.canDelegate &&
    f.taskClass !== 'small' &&
    f.edits > 0 &&
    f.unverifiedSince === null &&
    lastCheck?.exitCode === 0 &&
    !f.reviewed
  ) {
    items.push({ id: 'open:review' });
  }
  
  
  if (f.shape !== 'change' && f.canRecord && f.rereadPaths.length > 0) {
    items.push({ id: 'open:reread', paths: f.rereadPaths });
  }
  
  if (f.childGaps.length > 0)
    items.push({ id: 'open:child_gaps', gaps: f.childGaps });

  if (f.serialReadTurns >= CARD_MARKS.serialReadAdviceAfter) {
    items.push({ id: 'advice:serial_reads', turns: f.serialReadTurns });
  }
  if (f.stall) items.push({ id: 'advice:stall', ...f.stall });
  if (f.nearBudget) items.push({ id: 'advice:budget' });
  return items;
}

export function cardDue(input: {
  hasNews: boolean;
  step: number;
  workingSetSize: number;
}): boolean {
  return (
    input.hasNews ||
    (input.step > CARD_MARKS.quietSteps && input.workingSetSize > 0)
  );
}
