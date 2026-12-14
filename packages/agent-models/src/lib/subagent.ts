/**
 * Sub-agent delegate brief, report shapes, and header encoding for parent digest.
 */

import type { RunUsage } from './run.js';
import type { TaskFinding } from './task-state.js';

export type SubagentThoroughness = 'quick' | 'medium' | 'thorough';

export type SubagentSpec = {
  profile: string;
  objective: string;
  scope: string;
  outputFocus?: string;
  thoroughness?: SubagentThoroughness;
  paths?: string[];
  resume?: string;
};

export type SubagentStatus = 'completed' | 'incomplete' | 'error' | 'cancelled';

export type SubagentReport = {
  status: 'done' | 'partial' | 'blocked';
  summary: string;
  findings?: { claim: string; evidence?: string; verification?: TaskFinding['verification'] }[];
  issues?: {
    location: string;
    problem: string;
    fix?: string;
    severity?: 'high' | 'medium' | 'low';
  }[];
  openQuestions?: string[];
};

export type SubagentResult = {
  subRunId: string;
  subThreadId: string;
  profile: string;
  status: SubagentStatus;
  digest: string;
  iterations: number;
  toolCalls: number;
  limitReason?: string;
  usage: RunUsage;
  reportSha?: string;
  reportStatus?: SubagentReportStatus;
  findings?: TaskFinding[];
  openQuestions?: string[];
};

export type SubagentReportStatus = SubagentReport['status'];

export type SubagentHeader = {
  profile: string;
  subThreadId: string;
  subRunId: string;
  status: SubagentStatus;
  iterations: number;
  toolCalls: number;
  reportSha?: string;
  reportStatus?: SubagentReportStatus;
};

const HEADER_PREFIX = 'subagent:';

/**
 * First line of a delegate tool result. The ledger stores tool content
 * verbatim, so this header is durable — the UI rebuilds sub-agent cards
 * from it on reload.
 */
export function encodeSubagentHeader(result: SubagentResult): string {
  return [
    `${HEADER_PREFIX}profile=${result.profile}`,
    `subThreadId=${result.subThreadId}`,
    `subRunId=${result.subRunId}`,
    `status=${result.status}`,
    `iterations=${result.iterations}`,
    `toolCalls=${result.toolCalls}`,
    ...(result.reportSha ? [`reportSha=${result.reportSha}`] : []),
    ...(result.reportStatus ? [`report=${result.reportStatus}`] : []),
  ].join(' ');
}

const STATUSES: SubagentStatus[] = ['completed', 'incomplete', 'error', 'cancelled'];
const REPORT_STATUSES: SubagentReportStatus[] = ['done', 'partial', 'blocked'];

/** Parse the header from a delegate tool result. Returns null if absent. */
export function parseSubagentHeader(content: string): SubagentHeader | null {
  const line = content.split('\n')[0] ?? '';
  if (!line.startsWith(HEADER_PREFIX)) return null;
  const fields = new Map<string, string>();
  for (const part of line.slice(HEADER_PREFIX.length).split(' ')) {
    const eq = part.indexOf('=');
    if (eq > 0) fields.set(part.slice(0, eq), part.slice(eq + 1));
  }
  const profile = fields.get('profile');
  const subThreadId = fields.get('subThreadId');
  const subRunId = fields.get('subRunId');
  if (!profile || !subThreadId || !subRunId) return null;
  const rawStatus = fields.get('status') as SubagentStatus | undefined;
  const reportSha = fields.get('reportSha');
  const reportStatus = fields.get('report') as SubagentReportStatus | undefined;
  return {
    profile,
    subThreadId,
    subRunId,
    status: rawStatus && STATUSES.includes(rawStatus) ? rawStatus : 'completed',
    iterations: Number(fields.get('iterations') ?? 0),
    toolCalls: Number(fields.get('toolCalls') ?? 0),
    ...(reportSha ? { reportSha } : {}),
    ...(reportStatus && REPORT_STATUSES.includes(reportStatus) ? { reportStatus } : {}),
  };
}

/** Body of a delegate tool result (everything after the header line). */
export function subagentDigestBody(content: string): string {
  const newline = content.indexOf('\n');
  return newline < 0 ? '' : content.slice(newline + 1).trim();
}
