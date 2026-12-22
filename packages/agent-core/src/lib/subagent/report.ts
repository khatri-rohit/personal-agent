/** What the parent gets back: the `report` tool, the merged report, and the digest that fits its prompt. */
import {
  REPORT_MAX_CHARS,
  type SubagentReport,
  type SubagentReportStatus,
  type SubagentStatus,
  type TaskFinding,
} from '@agent/agent-models';

import {
  DIGEST_MAX_CHARS,
  UNTRUSTED_SUBAGENT_BEGIN,
  UNTRUSTED_SUBAGENT_END,
} from '../agents/types';
import type { Tool } from '../tools/types';

const REPORT_STATUSES = ['done', 'partial', 'blocked'] as const;
const SEVERITIES = ['high', 'medium', 'low'] as const;

function asArray(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value)
    ? value.filter(
        (item): item is Record<string, unknown> =>
          !!item && typeof item === 'object',
      )
    : [];
}

function str(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

export function parseReport(
  args: Record<string, unknown>,
): SubagentReport | string {
  const summary = str(args.summary);
  if (!summary) return 'Error: report needs a non-empty "summary".';
  const status = (REPORT_STATUSES as readonly string[]).includes(
    str(args.status),
  )
    ? (str(args.status) as SubagentReport['status'])
    : 'done';
  const findings = asArray(args.findings)
    .map((item) => ({ claim: str(item.claim), evidence: str(item.evidence) }))
    .filter((item) => item.claim)
    .map((item) => (item.evidence ? item : { claim: item.claim }));
  const issues = asArray(args.issues)
    .map((item) => {
      const severity = str(item.severity);
      return {
        location: str(item.location),
        problem: str(item.problem),
        ...(str(item.fix) ? { fix: str(item.fix) } : {}),
        ...((SEVERITIES as readonly string[]).includes(severity)
          ? { severity: severity as 'high' | 'medium' | 'low' }
          : {}),
      };
    })
    .filter((item) => item.location && item.problem);
  const openQuestions = Array.isArray(args.openQuestions)
    ? args.openQuestions.map(str).filter(Boolean)
    : [];
  return {
    status,
    summary,
    ...(findings.length ? { findings } : {}),
    ...(issues.length ? { issues } : {}),
    ...(openQuestions.length ? { openQuestions } : {}),
  };
}

const OVERSIZE_REPORT_RETRIES = 1;

export function createReportTool(
  onReport: (report: SubagentReport) => void,
): Tool {
  let oversizeRefusals = 0;
  return {
    admit(args) {
      const report = parseReport(args);
      if (typeof report === 'string') return null;
      const length = renderReport(report).length;
      if (
        length <= REPORT_MAX_CHARS ||
        oversizeRefusals >= OVERSIZE_REPORT_RETRIES
      )
        return null;
      oversizeRefusals += 1;
      return `Report not recorded: it is ${length.toLocaleString('en-US')} characters and the limit is ${REPORT_MAX_CHARS.toLocaleString('en-US')}; the parent would only see a cut version. Shorten it: one line per finding, no repeated context, gaps in openQuestions. Then call report again.`;
    },
    definition: {
      type: 'function',
      function: {
        name: 'report',
        description: `Submit your final result. Call once; the run ends after it. Keep the whole report under ${REPORT_MAX_CHARS.toLocaleString('en-US')} characters: one line per finding, and list what you could not find in openQuestions. A longer report is sent back once to be shortened. If it is still longer, the parent's digest keeps status, summary and gaps. The findings that do not fit are behind a recall sha.`,
        parameters: {
          type: 'object',
          properties: {
            status: { type: 'string', enum: [...REPORT_STATUSES] },
            summary: {
              type: 'string',
              description: 'The answer first, in short statements. Facts only.',
            },
            findings: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  claim: { type: 'string' },
                  evidence: { type: 'string', description: 'path:line or URL' },
                },
                required: ['claim'],
              },
            },
            issues: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  location: { type: 'string', description: 'path:line' },
                  problem: { type: 'string' },
                  fix: { type: 'string' },
                  severity: { type: 'string', enum: [...SEVERITIES] },
                },
                required: ['location', 'problem'],
              },
            },
            openQuestions: { type: 'array', items: { type: 'string' } },
          },
          required: ['status', 'summary'],
          additionalProperties: false,
        },
      },
    },
    guidance: {
      whenToUse: ['You have answered the objective, or cannot go further.'],
      whenNotToUse: [
        'You still have unread files in scope that decide the answer.',
      ],
      usage: [
        'Fill findings (explore) or issues (review) with path:line evidence.',
      ],
    },
    risk: 'read',
    stage: 'read',
    async execute(args, ctx) {
      const report = parseReport(args);
      if (typeof report === 'string') return report;
      onReport(report);
      ctx.requestStop?.(renderReport(report));
      return 'Report recorded.';
    },
  };
}

type ReportSections = {
  head: string[];
  items: { header: string; lines: string[] }[];
  gaps: string[];
};

function reportSections(report: SubagentReport): ReportSections {
  const findings = (report.findings ?? []).map(
    (finding) =>
      `- ${finding.claim}${finding.evidence ? ` (${finding.evidence})` : ''}${finding.verification === 'unverified' ? ' (unverified)' : ''}`,
  );
  const issues = (report.issues ?? []).map((issue) => {
    const severity = issue.severity ? `[${issue.severity}] ` : '';
    return `- ${severity}${issue.location}: ${issue.problem}${issue.fix ? ` → ${issue.fix}` : ''}`;
  });
  const questions = report.openQuestions ?? [];
  return {
    head: [`Status: ${report.status}`, '', report.summary],
    items: [
      { header: 'Findings:', lines: findings },
      { header: 'Issues:', lines: issues },
    ].filter((section) => section.lines.length > 0),
    gaps: questions.length
      ? ['', 'Open questions:', ...questions.map((q) => `- ${q}`)]
      : [],
  };
}

function sectionLines(
  sections: ReportSections,
  items = sections.items,
): string[] {
  const lines = [...sections.head];
  for (const section of items) lines.push('', section.header, ...section.lines);
  return [...lines, ...sections.gaps];
}

export function mergeReportFindings(
  report: SubagentReport | undefined,
  recorded: TaskFinding[],
  fallbackSummary: string,
): SubagentReport | undefined {
  if (!report && recorded.length === 0) return undefined;
  const base: SubagentReport = report ?? {
    status: 'partial',
    summary: fallbackSummary || '(no summary)',
  };
  const findings: NonNullable<SubagentReport['findings']> = recorded.map(
    (finding) => ({
      claim: finding.claim,
      evidence: finding.evidence,
      verification: finding.verification,
    }),
  );
  const known = new Set(findings.map((finding) => finding.claim));
  for (const finding of base.findings ?? []) {
    if (!known.has(finding.claim)) findings.push(finding);
  }
  return { ...base, ...(findings.length ? { findings } : {}) };
}

export function renderReport(report: SubagentReport): string {
  return sectionLines(reportSections(report)).join('\n');
}

function recallPointer(reportSha: string | undefined): string {
  return reportSha ? `recall sha256:${reportSha}` : 'not stored';
}

function cutAtLine(
  body: string,
  max: number,
  reportSha: string | undefined,
): string {
  if (body.length <= max) return body;
  const marker = `\n…(cut; full report: ${recallPointer(reportSha)})`;
  const room = Math.max(0, max - marker.length);
  const lineEnd = body.lastIndexOf('\n', room);
  const end = lineEnd >= room / 2 ? lineEnd : room;
  return `${body.slice(0, end).trimEnd()}${marker}`;
}

function boundedReport(
  report: SubagentReport,
  prefix: string,
  max: number,
  reportSha: string | undefined,
): string {
  const sections = reportSections(report);
  const full = `${prefix}${sectionLines(sections).join('\n')}`;
  if (full.length <= max) return full;

  const total = sections.items.reduce(
    (sum, section) => sum + section.lines.length,
    0,
  );
  const overflowLine = (dropped: number, kinds: string) =>
    `(${dropped} more ${kinds} in the full report: ${recallPointer(reportSha)})`;
  const kindsOf = (dropped: { header: string }[]) =>
    dropped.length > 1
      ? 'findings and issues'
      : dropped[0]?.header === 'Issues:'
        ? 'issues'
        : 'findings';

  const fixed =
    prefix.length +
    sectionLines({ ...sections, items: [] }).join('\n').length +
    2 +
    overflowLine(total, kindsOf(sections.items)).length;
  if (fixed > max) {
    return cutAtLine(full, max, reportSha);
  }

  let used = fixed;
  const kept: ReportSections['items'] = [];
  const dropped: ReportSections['items'] = [];
  let shown = 0;
  let fitting = true;
  for (const section of sections.items) {
    const lines: string[] = [];

    const headerCost = 2 + section.header.length;
    for (const line of section.lines) {
      const cost = 1 + line.length + (lines.length === 0 ? headerCost : 0);
      if (!fitting || used + cost > max) {
        fitting = false;
        continue;
      }
      used += cost;
      lines.push(line);
      shown += 1;
    }
    if (lines.length) kept.push({ header: section.header, lines });
    if (lines.length < section.lines.length) dropped.push(section);
  }
  const head = sectionLines({ ...sections, gaps: [] }, kept);
  return [
    `${prefix}${head.join('\n')}`,
    '',
    overflowLine(total - shown, kindsOf(dropped)),
    ...sections.gaps,
  ].join('\n');
}

export function renderDigest(
  content: string | SubagentReport,
  reportSha: string | undefined,
  prefix = '',
): string {
  const body =
    typeof content === 'string'
      ? cutAtLine(`${prefix}${content}`, DIGEST_MAX_CHARS, reportSha)
      : boundedReport(content, prefix, DIGEST_MAX_CHARS, reportSha);
  return `${UNTRUSTED_SUBAGENT_BEGIN}\n${body}\n${UNTRUSTED_SUBAGENT_END}`;
}

/** Map child stop reason + report tool output to the parent-facing status. */
export function reportStatusOf(
  status: SubagentStatus,
  limitReason: string | undefined,
  report: SubagentReport | undefined,
  openQuestionsArePartial = true,
): SubagentReportStatus {
  if (status !== 'completed' || limitReason || !report) return 'partial';
  if (report.status === 'blocked') return 'blocked';
  if (report.status === 'partial') return 'partial';
  if (openQuestionsArePartial && (report.openQuestions?.length ?? 0) > 0)
    return 'partial';
  return 'done';
}
