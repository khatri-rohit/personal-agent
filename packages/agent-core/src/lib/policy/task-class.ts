/**
 * Task size classification from user text and signals.
 */

import { TASK_CLASS_MARKS, type TaskClass } from '@agent/agent-models';

export type TaskSize = {
  steps: number;
  editedFiles: number;
  edits: number;
  findings: number;
};

function reaches(size: TaskSize, marks: (typeof TASK_CLASS_MARKS)['medium' | 'long']): boolean {
  return (
    size.steps >= marks.steps ||
    size.editedFiles >= marks.editedFiles ||
    size.edits >= marks.edits ||
    size.findings >= marks.findings
  );
}


export function taskClassFor(size: TaskSize): TaskClass {
  if (reaches(size, TASK_CLASS_MARKS.long)) return 'long';
  if (reaches(size, TASK_CLASS_MARKS.medium)) return 'medium';
  return 'small';
}
