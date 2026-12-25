/** Reduce trace events into task phase, working set, and findings (model-free). */
import {
  FINDING_CLAIM_MAX_CHARS,
  FINDING_EVIDENCE_MAX_CHARS,
  FINDINGS_MAX,
  parseSubagentHeader,
  TASK_STATE_COMMANDS_MAX,
  type CarriedCheck,
  type RunPosture,
  type TaskClass,
  type TaskCommand,
  type TaskFinding,
  type TaskPhase,
  type TaskShape,
  type TaskStateSnapshot,
  type TraceEvent,
  type WorkingSetEntry,
} from '@agent/agent-models';

import { taskClassFor } from '../policy';
import { pathFromToolArgs } from '../tools/call-identity';
import {
  builtinToolTraits,
  toolArgs,
  type ToolTraits,
  type TraitsOf,
} from '../tools/traits';
import {
  citedPath,
  evidenceParts,
  readRecordedResult,
} from '../tools/finding-evidence';
import { EMPTY_PROOF, type ProofCatalog } from './discover-proof-commands';

type PhaseChange = { from: TaskPhase; to: TaskPhase; cause: string };

function argString(args: unknown, key: string): string {
  if (args === null || typeof args !== 'object') return '';
  const value = (args as Record<string, unknown>)[key];
  return typeof value === 'string' ? value.trim() : '';
}

const CLASS_RANK: Record<TaskClass, number> = { small: 0, medium: 1, long: 2 };

const CHILD_GAPS_MAX = 20;

/**
 * The task's provisional shape from the run's setup, never from the
 * request's words. A home run (no workspace) answers; a read-only posture
 * (ask, plan) cannot edit, so it researches; an agent in a workspace is
 * unknown until evidence says: an edit makes it a change, a recorded
 * finding makes it research.
 */
export function inferTaskShape(
  hasWorkspace: boolean,
  posture: RunPosture,
): TaskShape {
  if (!hasWorkspace) return 'answer';
  return posture === 'agent' ? 'unknown' : 'research';
}

export class TaskStateTracker {
  private phase: TaskPhase = 'orient';
  private currentIteration = 0;
  private klass: TaskClass = 'small';
  private shapeValue: TaskShape = 'unknown';
  private readonly findings: TaskFinding[] = [];
  private readonly cited = new Set<string>();
  private readonly childGaps: string[] = [];
  private readonly restored = new Map<string, number>();
  private readonly workingSet = new Map<string, WorkingSetEntry>();
  private edits = 0;
  private carriedEdits = false;
  /** This run made an edit, or one whose end nobody saw. */
  private mayHaveEdited = false;
  private failedEdits = 0;
  private toolErrors = 0;
  private unverifiedSince: number | null = null;
  private lastCheck: TaskCommand | null = null;
  private reviewed = false;
  private lastEvidence = 0;
  private evidenceMoments = 0;
  private readonly commands: TaskCommand[] = [];
  private readonly phaseIterations: Partial<Record<TaskPhase, number>> = {};
  private readonly calls = new Map<
    string,
    { name: string; args: unknown; iteration: number }
  >();
  private readonly uncheckedFiles = new Set<string>();
  private proof: ProofCatalog = EMPTY_PROOF;

  constructor(private readonly traitsOf: TraitsOf = builtinToolTraits) {}

  setProof(catalog: ProofCatalog): void {
    this.proof = catalog;
  }

  /** Start with what earlier runs left unproven, before this run's first step. */
  carry(left: CarriedCheck): void {
    this.carriedEdits = true;
    if (left.state === 'failed') {
      this.lastCheck = left.check;
      return;
    }
    this.unverifiedSince = 0;
    for (const file of left.files) this.uncheckedFiles.add(file);
  }

  get proofCommand(): string | undefined {
    return this.proof.commands[0];
  }

  get proofSource(): string | undefined {
    return this.proof.source || undefined;
  }

  private commandIsCheck(
    traits: ToolTraits | undefined,
    args: unknown,
  ): boolean {
    return traits?.isCheck?.(toolArgs(args)) ?? false;
  }

  private fileOf(traits: ToolTraits | undefined, args: unknown): string | null {
    return traits?.file?.(toolArgs(args)) ?? null;
  }

  get current(): TaskPhase {
    return this.phase;
  }

  get iteration(): number {
    return this.currentIteration;
  }

  get taskClass(): TaskClass {
    return this.klass;
  }

  get shape(): TaskShape {
    return this.shapeValue;
  }

  get stepsSinceEvidence(): number {
    return Math.max(0, this.currentIteration - this.lastEvidence);
  }

  get evidenceCount(): number {
    return this.evidenceMoments;
  }

  get findingCount(): number {
    return this.findings.length;
  }

  get childGapCount(): number {
    return this.childGaps.length;
  }

  setShape(shape: TaskShape): void {
    this.shapeValue = shape;
  }

  isCited(path: string): boolean {
    return this.cited.has(path);
  }

  uncitedRestoredPaths(): string[] {
    return [...this.restored.keys()].filter((path) => !this.cited.has(path));
  }

  wasRestored(path: string): boolean {
    return this.restored.has(path);
  }

  get unchecked(): boolean {
    return this.unverifiedSince !== null;
  }

  /** What is unchecked is all an earlier run's: this one changed nothing. */
  get onlyEarlierEdits(): boolean {
    return this.unverifiedSince === 0 && !this.mayHaveEdited;
  }

  get failedCheckAfterEdits(): TaskCommand | null {
    const check = this.lastCheck;
    const edited = this.edits > 0 || this.carriedEdits;
    if (!edited || this.unverifiedSince !== null || !check) return null;
    return check.exitCode !== undefined && check.exitCode !== 0 ? check : null;
  }

  callIteration(toolCallId: string): number | undefined {
    return this.calls.get(toolCallId)?.iteration;
  }

  lastTouch(path: string): number | undefined {
    const entry = this.workingSet.get(path);
    if (!entry) return undefined;
    const touches = [entry.lastReadIteration, entry.lastEditIteration].filter(
      (value): value is number => value !== undefined,
    );
    return touches.length > 0 ? Math.max(...touches) : undefined;
  }

  isUnchecked(path: string): boolean {
    return this.uncheckedFiles.has(path);
  }

  apply(event: TraceEvent): PhaseChange | null {
    switch (event.type) {
      case 'run_start':
        if (event.taskShape) this.shapeValue = event.taskShape;
        return null;
      case 'llm_request':
        if (event.final) return null;
        this.currentIteration = event.iteration;
        this.phaseIterations[this.phase] =
          (this.phaseIterations[this.phase] ?? 0) + 1;
        this.promote();
        return null;
      case 'llm_response':
        if (event.hasToolCalls || this.phase === 'blocked') return null;
        return this.move('report', 'answer');
      case 'tool_start':
        if (event.toolCallId) {
          this.calls.set(event.toolCallId, {
            name: event.toolName,
            args: event.args,
            iteration: event.iteration,
          });
        }
        return this.onToolStart(event.toolName, event.args);
      case 'tool_complete':
        this.onToolComplete(event);
        return null;
      case 'tool_error': {
        this.toolErrors += 1;
        const traits = this.traitsOf(event.toolName);
        if (traits?.effect === 'change') {
          const path = this.fileOf(
            traits,
            event.toolCallId
              ? this.calls.get(event.toolCallId)?.args
              : undefined,
          );
          if (event.unknown) {
            this.mayHaveEdited = true;
            this.unverifiedSince ??= event.iteration;
            if (path) this.uncheckedFiles.add(path);
            return null;
          }
          this.failedEdits += 1;
          if (path) this.entry(path).failedEdits += 1;
        }
        return null;
      }
      case 'limit':
        return this.move('blocked', 'limit');
      case 'child_findings':
        this.mergeChildFindings(event);
        return null;
      case 'context_restored': {
        if (event.kind !== 'exact') return null;
        const path = pathFromToolArgs({ path: event.path });
        if (path) this.restored.set(path, event.iteration);
        return null;
      }
      default:
        return null;
    }
  }

  snapshot(): TaskStateSnapshot {
    return {
      phase: this.phase,
      iteration: this.currentIteration,
      taskClass: this.klass,
      shape: this.shapeValue,
      workingSet: [...this.workingSet.values()].map((entry) => ({ ...entry })),
      evidence: {
        edits: this.edits,
        failedEdits: this.failedEdits,
        commands: [...this.commands],
        toolErrors: this.toolErrors,
        unverifiedSince: this.unverifiedSince,
        uncheckedFiles: [...this.uncheckedFiles],
        lastCheck: this.lastCheck,
        reviewed: this.reviewed,
        findings: this.findings.map((finding) => ({ ...finding })),
        lastEvidenceIteration: this.lastEvidence,
      },
      phaseIterations: { ...this.phaseIterations },
      childGaps: [...this.childGaps],
    };
  }

  private onToolStart(name: string, args: unknown): PhaseChange | null {
    const traits = this.traitsOf(name);
    switch (traits?.effect) {
      case 'record':
        return this.move('record', name);
      case 'change':
        return this.move('change', name);
      case 'command':
        if (!this.commandIsCheck(traits, args))
          return this.move('locate', 'command');
        return this.move(
          'verify',
          this.unverifiedSince !== null ? 'check after edit' : 'check',
        );
      case 'subagent': {
        const profile = argString(args, 'profile');
        if (profile === 'review') {
          this.reviewed = true;
          return this.move('verify', 'delegate review');
        }
        if (profile === 'explore')
          return this.move('locate', 'delegate explore');
        return null;
      }
      case 'read': {
        const path = this.fileOf(traits, args);
        if (path !== null && this.uncheckedFiles.has(path))
          return this.move('change', name);
        return this.move('locate', name);
      }
      default:
        return null;
    }
  }

  private onToolComplete(
    event: Extract<TraceEvent, { type: 'tool_complete' }>,
  ): void {
    const call = event.toolCallId
      ? this.calls.get(event.toolCallId)
      : undefined;
    const traits = this.traitsOf(event.toolName);
    if (traits?.effect === 'record') {
      if (event.resultPreview.startsWith('Recorded'))
        this.recordFinding(call?.args, event.resultPreview);
      return;
    }
    if (traits?.effect === 'subagent') {
      if (parseSubagentHeader(event.resultPreview)?.reportStatus)
        this.noteEvidence(event.iteration);
      return;
    }
    const path = this.fileOf(traits, call?.args) ?? '';
    if (traits?.effect === 'read') {
      if (!traits.lineRange || !path) return;
      const entry = this.entry(path);
      entry.reads += 1;
      entry.lastReadIteration = event.iteration;
      const range = traits.lineRange(event.resultPreview);
      if (range?.of !== undefined)
        entry.lastRange = { from: range.from, to: range.to, of: range.of };
      return;
    }
    if (traits?.effect === 'act') {
      if (event.newPage && event.outcome !== 'error')
        this.noteEvidence(event.iteration);
      return;
    }
    if (traits?.effect === 'change') {
      if (event.outcome === 'error') {
        this.failedEdits += 1;
        if (path) this.entry(path).failedEdits += 1;
        return;
      }
      this.edits += 1;
      this.mayHaveEdited = true;
      this.noteEvidence(event.iteration);
      this.shapeValue = 'change';
      this.unverifiedSince ??= event.iteration;
      if (path) {
        this.uncheckedFiles.add(path);
        const entry = this.entry(path);
        entry.edits += 1;
        entry.lastEditIteration = event.iteration;
      }
      return;
    }
    if (traits?.effect === 'command') {
      const args = toolArgs(call?.args);
      const command = traits.repeatKey?.(args) ?? '';
      const ran = event.exitCode !== undefined;
      const record: TaskCommand = {
        command,
        ...(ran ? { exitCode: event.exitCode } : {}),
        iteration: event.iteration,
        afterEdit: this.unverifiedSince !== null,
        check: this.commandIsCheck(traits, args),
      };
      this.commands.push(record);
      if (this.commands.length > TASK_STATE_COMMANDS_MAX) this.commands.shift();
      if (ran && record.check) {
        const newlyGreen =
          this.lastCheck === null || this.lastCheck.exitCode !== 0;
        if (
          event.exitCode === 0 &&
          (this.unverifiedSince !== null || newlyGreen)
        )
          this.noteEvidence(event.iteration);
        this.lastCheck = record;
        this.unverifiedSince = null;
        this.uncheckedFiles.clear();
      }
    }
  }

  private recordFinding(args: unknown, result: string): void {
    const claim = argString(args, 'claim').slice(0, FINDING_CLAIM_MAX_CHARS);
    const read = readRecordedResult(result);
    const evidence = (read.evidence ?? argString(args, 'evidence')).slice(
      0,
      FINDING_EVIDENCE_MAX_CHARS,
    );
    if (!claim || !evidence) return;
    const { verification } = read;
    const same = this.findings.find((finding) => finding.claim === claim);
    if (same) {
      if (same.verification !== 'unverified' || verification === 'unverified')
        return;
      same.evidence = evidence;
      same.verification = verification;
      same.iteration = this.currentIteration;
      this.noteEvidence(this.currentIteration);
    } else {
      const topic = argString(args, 'topic');
      this.findings.push({
        claim,
        evidence,
        ...(topic ? { topic } : {}),
        iteration: this.currentIteration,
        verification,
      });
      if (this.findings.length > FINDINGS_MAX) this.findings.shift();
      this.noteEvidence(this.currentIteration);
    }
    for (const part of evidenceParts(evidence)) {
      const path = citedPath(part);
      const canonical = path ? pathFromToolArgs({ path }) : null;
      if (canonical) this.cited.add(canonical);
    }
    if (this.shapeValue !== 'change') this.shapeValue = 'research';
  }

  private mergeChildFindings(
    event: Extract<TraceEvent, { type: 'child_findings' }>,
  ): void {
    for (const finding of event.findings) {
      const claim = finding.claim.slice(0, FINDING_CLAIM_MAX_CHARS);
      const evidence = finding.evidence.slice(0, FINDING_EVIDENCE_MAX_CHARS);
      if (
        !claim ||
        !evidence ||
        this.findings.some((known) => known.claim === claim)
      )
        continue;
      this.findings.push({
        ...finding,
        claim,
        evidence,
        iteration: event.iteration,
        source: event.subRunId,
      });
      if (this.findings.length > FINDINGS_MAX) this.findings.shift();
      for (const part of evidenceParts(evidence)) {
        const path = citedPath(part);
        const canonical = path ? pathFromToolArgs({ path }) : null;
        if (canonical) this.cited.add(canonical);
      }
    }
    for (const gap of event.openQuestions) {
      const text = gap.trim();
      if (text && !this.childGaps.includes(text)) this.childGaps.push(text);
    }
    if (this.childGaps.length > CHILD_GAPS_MAX)
      this.childGaps.splice(0, this.childGaps.length - CHILD_GAPS_MAX);
    if (event.findings.length > 0 && this.shapeValue !== 'change')
      this.shapeValue = 'research';
  }

  private noteEvidence(iteration: number): void {
    this.lastEvidence = Math.max(this.lastEvidence, iteration);
    this.evidenceMoments += 1;
  }

  private promote(): void {
    const next = taskClassFor({
      steps: this.currentIteration,
      editedFiles: [...this.workingSet.values()].filter(
        (entry) => entry.edits > 0,
      ).length,
      edits: this.edits,
      findings: this.findings.length,
    });
    if (CLASS_RANK[next] > CLASS_RANK[this.klass]) this.klass = next;
  }

  private entry(path: string): WorkingSetEntry {
    let entry = this.workingSet.get(path);
    if (!entry) {
      entry = { path, reads: 0, edits: 0, failedEdits: 0 };
      this.workingSet.set(path, entry);
    }
    return entry;
  }

  private move(to: TaskPhase, cause: string): PhaseChange | null {
    if (this.phase === to) return null;
    const change = { from: this.phase, to, cause };
    this.phase = to;
    return change;
  }
}
