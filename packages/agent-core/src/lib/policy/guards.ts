/**
 * Read-storm, repeat-call, and report-only admission helpers.
 */

import type { ToolStage } from '@agent/agent-models';


export function repeatAction(input: {
  
  count: number;
  limit: number;
  stage: ToolStage;
}): 'run' | 'answer' | 'halt' {
  const { count, limit, stage } = input;
  if (count <= limit || stage === 'exec') return 'run';
  if ((stage === 'read' || stage === 'network') && count <= limit * 2) return 'answer';
  return 'halt';
}


export function readStormAction(input: {
  
  attempts: number;
  limit: number;
}): 'run' | 'answer' | 'halt' {
  const { attempts, limit } = input;
  if (attempts <= limit) return 'run';
  if (attempts <= limit * 2) return 'answer';
  return 'halt';
}


export function reportOnlyCall(input: {
  toolName: string;
  hasReport: boolean;
  maxToolCalls: number | undefined;
  used: number;
}): boolean {
  return (
    input.maxToolCalls !== undefined &&
    input.hasReport &&
    input.toolName !== 'report' &&
    input.used >= input.maxToolCalls - 1
  );
}
