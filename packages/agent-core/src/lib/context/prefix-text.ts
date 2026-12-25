/** The text blocks in front of the conversation: memory, rules, the last run, and what compaction dropped. */
import {
  describeUpload,
  fileMentions,
  isResumableStop,
  threadMentions,
  uploads,
  type LedgerEnvelope,
  type MemoryFiles,
  type Snapshot,
  type ThreadLastRun,
} from '@agent/agent-models';

import {
  isSkillBody,
  skillLoadFromArgs,
  type SkillLoad,
} from '../tools/load-skill';
import { restoredFilesSection } from './restore-files';

export function buildMemoryPrompt(memory: MemoryFiles): string {
  const user = memory.user.trim();
  const notes = memory.notes.trim();
  const parts: string[] = [];
  if (user) {
    parts.push(
      [
        '# User profile (USER.md)',
        'Durable facts. Adapt tone and working style. Do not recite unless asked.',
        'Do not invent a biography beyond this block.',
        '',
        user,
      ].join('\n'),
    );
  } else {
    parts.push(
      [
        '# User profile (USER.md)',
        'Empty. Do not invent a biography, job title, or preferences.',
      ].join('\n'),
    );
  }
  if (notes) {
    const notesTitle =
      memory.agentsMd || memory.project
        ? '# Workspace notes (this folder)'
        : '# Agent notes (MEMORY.md)';
    parts.push([notesTitle, notes].join('\n'));
  }
  return parts.join('\n\n');
}

export function buildRulesPrompt(memory: MemoryFiles): string {
  const parts: string[] = [];
  const agents = memory.agentsMd?.trim() ?? '';
  const project = memory.project?.trim() ?? '';
  if (agents) {
    parts.push(['# Project instructions (AGENTS.md)', agents].join('\n'));
  }
  if (project) {
    parts.push(['# Project notes (PROJECT.md)', project].join('\n'));
  }
  return parts.join('\n\n');
}

/** What the next run must know about one that ended early; '' when it finished. */
export function formatLastRunPrompt(lastRun: ThreadLastRun): string {
  if (!lastRun.incomplete && lastRun.status === 'completed') return '';
  const reason =
    lastRun.limitReason ??
    (lastRun.status === 'error'
      ? 'Run ended with an error'
      : 'Run stopped early');
  const resumable = isResumableStop(reason);
  return [
    '# Last run',
    `The previous run on this thread ended early (status: ${lastRun.status}).`,
    `Reason: ${reason}`,
    ...(resumable
      ? [
          'If the user asks to continue: pick up from the last assistant message (the handoff) and the plan. Do not redo finished steps or repeat research already done.',
        ]
      : []),
    'Workspace files may have changed since any tool results below. Re-read before editing or relying on those results.',
  ].join('\n');
}

/** What stands for the turns compaction folded: brief, summary, their files, and what they referred to. */
export function compactedTurns(
  snapshot: Snapshot | null,
  envelopes: LedgerEnvelope[],
): string {
  if (!snapshot) return '';
  const parts: string[] = [];
  if (snapshot.brief) parts.push(`# Thread brief\n${snapshot.brief}`);
  if (snapshot.summary) {
    const restore = snapshot.transcriptSha
      ? `\n(Full text of these turns, tool results included: recall sha256:${snapshot.transcriptSha})`
      : '';
    parts.push(`# Earlier turns (compacted)\n${snapshot.summary}${restore}`);
  }
  parts.push(restoredFilesSection(snapshot.files ?? []));
  if (snapshot.throughSeq > 0)
    parts.push(compactedReferences(envelopes, snapshot.throughSeq));
  return parts.filter(Boolean).join('\n\n');
}

function compactedReferences(
  envelopes: LedgerEnvelope[],
  throughSeq: number,
): string {
  const liveSkills = new Set<string>();
  const foldedSkills: string[] = [];
  const threads: string[] = [];
  const seenThreads = new Set<string>();
  const files: string[] = [];
  const attached = new Map<string, string>();
  const seenFiles = new Set<string>();
  const loads = new Map<string, SkillLoad>();
  for (const envelope of envelopes) {
    const { record } = envelope;
    const folded = envelope.seq <= throughSeq;
    if (record.role === 'assistant') {
      for (const call of record.tool_calls ?? []) {
        if (call.type !== 'function' || call.function.name !== 'load_skill')
          continue;
        const load = skillLoadFromArgs(call.function.arguments);
        if (load && !load.file) loads.set(call.id, load);
      }
    } else if (record.role === 'tool') {
      const load = loads.get(record.tool_call_id);
      if (!load || !isSkillBody(record.content)) continue;
      if (folded) foldedSkills.push(load.name);
      else liveSkills.add(load.name.toLowerCase());
    } else if (record.role === 'user' && folded) {
      foldedSkills.push(...(envelope.skills?.selected ?? []));
      for (const mention of threadMentions(envelope.attachments)) {
        if (
          mention.threadId === envelope.threadId ||
          seenThreads.has(mention.threadId)
        )
          continue;
        seenThreads.add(mention.threadId);
        threads.push(`"${mention.title}" (thread_id ${mention.threadId})`);
      }
      for (const mention of fileMentions(envelope.attachments)) {
        if (seenFiles.has(mention.path)) continue;
        seenFiles.add(mention.path);
        files.push(mention.path);
      }
      for (const file of uploads(envelope.attachments))
        attached.set(file.sha256, describeUpload(file));
    }
  }
  const skills: string[] = [];
  const seen = new Set<string>(liveSkills);
  for (let i = foldedSkills.length - 1; i >= 0; i--) {
    const name = foldedSkills[i]!;
    if (seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    skills.push(name);
  }
  const lines: string[] = [];
  if (skills.length > 0) {
    lines.push(
      `Skills used in the compacted turns (their instructions are no longer above; load again with load_skill before relying on them): ${skills.join(', ')}`,
    );
  }
  if (threads.length > 0) {
    lines.push(
      `Threads attached in the compacted turns (read with read_thread): ${threads.join('; ')}`,
    );
  }
  if (files.length > 0) {
    lines.push(
      `Files attached in the compacted turns (read with read_file / glob / grep): ${files.join('; ')}`,
    );
  }
  if (attached.size > 0) {
    lines.push(
      `Files the user attached in the compacted turns (read with read_attachment): ${[...attached.values()].join('; ')}`,
    );
  }
  return lines.join('\n');
}
