/** Admit, gate, stage, and execute one model turn's tool calls. */
import type {
  ChatCompletionMessageParam,
  ChatCompletionMessageToolCall,
} from 'openai/resources/chat/completions';

import {
  CHARS_PER_TOKEN,
  ChoiceSkipped,
  CARD_MARKS,
  limitMessage,
  type ModelTurn,
  type ToolContext,
  type ToolStage,
} from '@agent/agent-models';

import { EPHEMERAL_NOTE } from '../context/residency';
import { estimatePromptTokens } from '../model/estimate-prompt-tokens';
import { getSkill } from '../tools/skills/catalog';
import {
  skillAlreadyLoadedNote,
  skillBodyInPrompt,
} from '../tools/skills/load-skill';
import type { Tool } from '../tools/types';
import { toolStage } from '../tools/traits';
import { UNTRUSTED_WEB_BEGIN } from '../tools/web/trust';
import { REPEAT_BLOCKED, type AdmissionRun, type Verdict } from './admission';
import { guardResultWindow, manageResidency } from './residency-pass';
import { PAGE_TURN_STOPPED } from './page-run';
import { tracePolicyDecision } from './policy-trace';
import {
  emitTurnCompleted,
  noteLimit,
  pushHarnessNote,
  raiseForBrowser,
  showToolImages,
  toolArgsPreview,
  type CoreResult,
  type RunState,
} from './run-state';
import { advisorNote, budgetNote, progressNote } from './steering-notes';
import { throwIfAborted, withTimeout } from './timeout';
import { preview } from './tool-call-record';
import {
  completeAfterDeferredChoice,
  completeAfterLimit,
  finishRequestedStop,
} from './turn-finish';

const USER_SKIPPED_CHOICE =
  'User skipped this choice to decide later. Do not pick an option or continue work that depends on it.';

const RESULT_PREVIEW_MAX = 20_000;

const SERIAL_READ_NOTE_EVERY = CARD_MARKS.serialReadAdviceAfter;

const SKIP_LIMIT_REACHED = limitMessage(
  'limit.tools',
  'Skipped: tool call limit reached.',
);

type ReadyToolCall = {
  toolCall: ChatCompletionMessageToolCall;
  toolName: string;
  tool: Tool;
  args: Record<string, unknown>;
};

type AdmitResult =
  | { kind: 'ready'; call: ReadyToolCall }
  | { kind: 'filled' }
  | {
      kind: 'halt';
      reason: 'limit' | 'repeat';
      toolCall: ChatCompletionMessageToolCall;
    };

type BatchOutcome = 'ok' | 'deferred' | 'halted';

function isPageCall(s: RunState, call: ReadyToolCall): boolean {
  return s.traitsOf(call.toolName)?.dependsOn === 'page';
}

function withSerialReadNote(
  s: RunState,
  toolName: string,
  result: string,
): string {
  if (!s.serialReadNoteDue) return result;
  s.serialReadNoteDue = false;
  const perCall = estimatePromptTokens(s.prompt.list, s.tools.definitions);
  s.trace({
    type: 'tool_note',
    runId: s.runId,
    iteration: s.iterations,
    toolName,
    note: 'serial_reads',
    count: s.serialReadTurns,
  });
  if (s.flags.stateCard) return result;
  return `${result}\n\n(note) ${s.serialReadTurns} turns in a row each made one read call, and every turn re-sends ~${Math.round(perCall / 1000)}k tokens of context. Put independent reads and searches in one turn; they run in parallel.`;
}

function withWebSliceNote(
  s: RunState,
  args: Record<string, unknown>,
  result: string,
): string {
  const count = s.webSources.sliceNoteDue(args, result);
  if (count === undefined) return result;
  s.trace({
    type: 'tool_note',
    runId: s.runId,
    iteration: s.iterations,
    toolName: 'web_fetch',
    note: 'web_slices',
    count,
  });
  const delegate = s.can.delegate
    ? ', or delegate(explore) to read a long source for you'
    : '';
  return `${result}\n\n(note) ${count} slices of this source read in order; every slice stays in context. Use query="…" to jump to what you need${delegate}.`;
}

function shapeToolResult(
  s: RunState,
  toolName: string,
  args: Record<string, unknown>,
  raw: string,
  toolCallId: string,
): string {
  return withSerialReadNote(
    s,
    toolName,
    shapeBareResult(s, toolName, args, raw, toolCallId),
  );
}

function shapeBareResult(
  s: RunState,
  toolName: string,
  args: Record<string, unknown>,
  raw: string,
  toolCallId: string,
): string {
  const cap = s.tools.byName.get(toolName)?.outputCap;
  const result =
    cap !== undefined && raw.length > cap
      ? `${raw.slice(0, cap)}\n\n(${toolName} output capped at ${cap} chars)`
      : raw;
  const traits = s.traitsOf(toolName);
  const filePath = traits?.file?.(args) ?? null;
  if (traits?.restores?.(args) && !result.startsWith('Error')) {
    s.trace({
      type: 'context_restored',
      runId: s.runId,
      iteration: s.iterations,
      toolCallId,
      kind: 'recall',
    });
  }
  if (traits?.lineRange) {
    const readPath = filePath;
    if (readPath === null) return result;
    const shaped = s.readDedupe.apply(
      readPath,
      args,
      result,
      s.iterations,
      toolCallId,
    );
    if (shaped.restored) {
      s.trace({
        type: 'context_restored',
        runId: s.runId,
        iteration: s.iterations,
        toolCallId,
        kind: shaped.restored,
        path: readPath,
      });
      if (!s.reread.spend(readPath, result.length)) {
        s.ephemeralCalls.add(toolCallId);
        tracePolicyDecision(
          s,
          'guard',
          ['reread_budget'],
          're-read past the run budget: served once, then carded',
          {
            path: readPath,
            chars: result.length,
          },
        );
        return `${shaped.text}\n\n${EPHEMERAL_NOTE}`;
      }
    }
    if (shaped.deduped) {
      tracePolicyDecision(
        s,
        'guard',
        [`dedupe_answered:${toolName}`],
        'identical result still in context',
        {
          path: readPath,
        },
      );
    }
    return shaped.text;
  }
  if (traits?.dependsOn === 'workspace') {
    const answered = s.readDedupe.applySearch(
      toolName,
      args,
      result,
      s.iterations,
      toolCallId,
    );
    if (answered !== result) {
      tracePolicyDecision(
        s,
        'guard',
        [`dedupe_answered:${toolName}`],
        'identical result still in context',
      );
    }
    return answered;
  }
  if (toolName === 'web_fetch') {
    return withWebSliceNote(s, args, result);
  }
  if (
    toolName === 'load_skill' &&
    !result.startsWith('Skill not found') &&
    !result.startsWith('Error:')
  ) {
    const name = String(args.skill_name ?? '').trim();
    const file =
      typeof args.file === 'string' && args.file.trim()
        ? args.file.trim()
        : undefined;
    if (!file && skillBodyInPrompt(s.prompt.list, name)) {
      tracePolicyDecision(
        s,
        'guard',
        ['dedupe_answered:load_skill'],
        'skill instructions already in context',
      );
      return skillAlreadyLoadedNote(getSkill(name)?.name ?? name);
    }
    if (!file) s.skillLoads.set(toolCallId, { name, iteration: s.iterations });
    const scope = getSkill(name)?.scope;
    s.trace({
      type: 'skill_loaded',
      runId: s.runId,
      iteration: s.iterations,
      name,
      ...(file ? { file } : {}),
      tokens: Math.ceil(result.length / CHARS_PER_TOKEN),
      source: 'model',
      ...(scope ? { scope } : {}),
    });
    return result;
  }
  if (changeSucceeded(s, toolName, result)) {
    if (filePath !== null) s.readDedupe.invalidatePath(filePath);
  } else if (traits?.effect === 'command') {
    s.readDedupe.clear();
  }
  return result;
}

function changeSucceeded(
  s: RunState,
  toolName: string,
  result: string,
): boolean {
  if (s.traitsOf(toolName)?.effect !== 'change') return false;
  return s.tools.byName.get(toolName)?.classify?.(result).outcome !== 'error';
}

function forkMessages(s: RunState): ChatCompletionMessageParam[] {
  const list = s.prompt.list;
  for (let i = list.length - 1; i >= 0; i--) {
    const message = list[i];
    if (message?.role === 'assistant' && message.tool_calls?.length) {
      return list.slice(0, i);
    }
  }
  return [...list];
}

function holdsBrowserText(message: ChatCompletionMessageParam): boolean {
  return (
    message.role === 'tool' &&
    typeof message.content === 'string' &&
    message.content.includes(`${UNTRUSTED_WEB_BEGIN}\norigin=browser\n`)
  );
}

function buildToolContext(s: RunState, toolCallId?: string): ToolContext {
  const { config, tools, signal, webSources } = s;
  const imageCall = config.supportsVision && toolCallId ? toolCallId : null;
  const storeImage = config.saveImage;
  const trustOf = (id: string) => {
    let trust = s.trustByCall.get(id);
    if (!trust) s.trustByCall.set(id, (trust = { urls: [], sources: [] }));
    return trust;
  };
  return {
    runId: s.runId,
    threadId: s.threadId,
    origin: s.origin,
    signal: signal ?? new AbortController().signal,
    ...(config.workspaceRoot !== undefined
      ? { workspaceRoot: config.workspaceRoot }
      : {}),
    ...(config.offerChoice
      ? {
          offerChoice: (
            request: Parameters<NonNullable<typeof config.offerChoice>>[0],
          ) => s.budget.waitingOnUser(config.offerChoice!(request)),
        }
      : {}),
    ...(config.requestApproval
      ? {
          requestApproval: (
            request: Parameters<NonNullable<typeof config.requestApproval>>[0],
          ) => s.budget.waitingOnUser(config.requestApproval!(request)),
        }
      : {}),
    ...(config.approvalRules ? { approvalRules: config.approvalRules } : {}),
    ...(config.subagents && s.can.delegate
      ? {
          spawnSubagent: (spec) =>
            config.subagents!(spec, {
              runId: s.runId,
              threadId: s.threadId,
              model: config.model,
              depth: config.depth ?? 0,
              posture: s.posture,
              signal: signal ?? new AbortController().signal,
              ...(config.workspaceRoot !== undefined
                ? { workspaceRoot: config.workspaceRoot }
                : {}),
              toolNames: [...tools.byName.keys()],
              contextBudget: s.contextBudget,
              flags: s.flags,
              remainingPromptTokens: s.budget.remaining(),
              forkMessages: () => forkMessages(s),
              ...(s.userRequest !== undefined
                ? { userRequest: s.userRequest }
                : {}),
              webTrust: () => webSources.snapshot(),
              ...(config.emit ? { emit: config.emit } : {}),
              ...(config.pinnedSkills
                ? { pinnedSkills: config.pinnedSkills }
                : {}),
              ...(config.recordCalls ? { recordCalls: true } : {}),
              ...(config.capacity ? { capacity: config.capacity } : {}),
              chargeUsage: (child) => s.budget.chargeChild(child),
              trace: s.trace,
              iteration: () => s.iterations,
            }),
        }
      : {}),
    requestStop: (content) => {
      s.stopContent = content;
    },
    ...(imageCall
      ? { showImage: (dataUrl: string) => void s.pendingImages.set(imageCall, dataUrl) }
      : {}),
    ...(storeImage && toolCallId
      ? {
          saveImage: async (dataUrl: string) => {
            const artifact = await storeImage(dataUrl);
            if (artifact) {
              const kept = s.artifactsByCall.get(toolCallId) ?? [];
              kept.push(artifact);
              s.artifactsByCall.set(toolCallId, kept);
            }
            return artifact;
          },
        }
      : {}),
    ...(config.browser ? { browser: config.browser } : {}),
    ...(config.browser && toolCallId
      ? { page: s.page.contextFor(toolCallId) }
      : {}),
    readBrowserPage: () =>
      s.page.hasShownPage() || s.prompt.list.some(holdsBrowserText),
    putBlob: (text) => webSources.putBlob(text),
    readBlob: (sha, offset, length) => webSources.readBlob(sha, offset, length),
    noteTrustedWebUrls: (urls) => {
      webSources.noteTrustedUrls(urls);
      if (toolCallId) trustOf(toolCallId).urls.push(...urls);
    },
    noteWebSource: (source) => {
      webSources.noteSource(source);
      if (toolCallId) {
        trustOf(toolCallId).sources.push({
          sha256: source.sha256,
          url: source.url,
          title: source.title,
        });
      }
    },
    getWebSource: (sha) => webSources.get(sha),
    getWebSourceByUrl: (url) => webSources.getByUrl(url),
    trustsWebUrl: (url) => webSources.trustsUrl(url),
    trustsWebSha: (sha) => webSources.trustsSha(sha),
    trace: s.trace,
  };
}

function admissionRun(s: RunState): AdmissionRun {
  return {
    byName: s.tools.byName,
    posture: s.posture,
    toolCalls: s.totalToolCalls,
    maxPromptTokens: s.limits.maxPromptTokens,
    canDelegate: s.can.delegate,
    research: s.steering,
    toolAdmit: (tool, args) => tool.admit?.(args, buildToolContext(s)),
  };
}

async function admitToolCall(
  s: RunState,
  toolCall: ChatCompletionMessageToolCall,
): Promise<AdmitResult> {
  const verdict: Verdict = s.admission.admit(toolCall, admissionRun(s));
  switch (verdict.kind) {
    case 'run':
      s.totalToolCalls += 1;
      return {
        kind: 'ready',
        call: {
          toolCall,
          toolName: verdict.toolName,
          tool: verdict.tool,
          args: verdict.args,
        },
      };
    case 'answer':
      if (verdict.gated) {
        s.trace({
          type: 'research_gate',
          runId: s.runId,
          iteration: s.iterations,
          toolName: verdict.gated.toolName,
          idleTokens: verdict.gated.idleTokens,
        });
      }
      await s.record.refuse(toolCall, verdict.text);
      if (verdict.decision) {
        tracePolicyDecision(
          s,
          'guard',
          verdict.decision.ids,
          verdict.decision.reason,
          verdict.decision.inputs,
        );
      }
      return { kind: 'filled' };
    case 'halt':
      if (verdict.refusal !== undefined)
        await s.record.refuse(toolCall, verdict.refusal);
      noteLimit(s, verdict.limit);
      return { kind: 'halt', reason: verdict.reason, toolCall };
  }
}

async function finishHalt(
  s: RunState,
  halt: Extract<AdmitResult, { kind: 'halt' }>,
  fromIndex: number,
  toolCalls: ChatCompletionMessageToolCall[],
): Promise<CoreResult> {
  const triggerAnswered = s.record.isAnswered(halt.toolCall.id);
  if (halt.reason === 'repeat') {
    if (!triggerAnswered) await s.record.refuse(halt.toolCall, REPEAT_BLOCKED);
    await s.record.skip(toolCalls.slice(fromIndex + 1), SKIP_LIMIT_REACHED);
  } else if (triggerAnswered) {
    await s.record.skip(toolCalls.slice(fromIndex + 1), SKIP_LIMIT_REACHED);
  } else {
    await s.record.skip(toolCalls.slice(fromIndex), SKIP_LIMIT_REACHED);
  }
  return completeAfterLimit(s);
}

function startCall(s: RunState, call: ReadyToolCall): void {
  s.trace({
    type: 'tool_start',
    runId: s.runId,
    iteration: s.iterations,
    toolName: call.toolName,
    toolCallId: call.toolCall.id,
    stage: toolStage(call.tool),
    args: call.args,
  });
  s.record.start(
    call.toolCall.id,
    call.toolName,
    toolArgsPreview(call.tool, call.args),
  );
}

function runTool(
  s: RunState,
  call: ReadyToolCall,
  toolCtx: ToolContext,
): Promise<string> {
  const ownsTimeout =
    call.tool.ownsTimeout === true || call.tool.risk === 'exec';
  return withTimeout(
    call.tool.execute(call.args, toolCtx),
    ownsTimeout ? 0 : s.limits.toolTimeoutMs,
    s.signal,
  );
}

async function settleReturned(
  s: RunState,
  call: ReadyToolCall,
  returned: string,
  resultChars: number,
  durationMs: number,
): Promise<'ok' | 'halted'> {
  const { toolCall, toolName, tool, args } = call;
  const classified = tool.classify?.(returned);
  const page = isPageCall(s, call)
    ? s.page.settle({
        toolCallId: toolCall.id,
        toolName,
        args,
        waits: s.traitsOf(toolName)?.waits === true,
        observe: s.traitsOf(toolName)?.observe === true,
      })
    : null;
  const result =
    page?.verdict === 'note'
      ? `${returned}\n\n(note) Nothing new after ${page.tries} tries of this call. Do something else, or tell the user what blocks you.`
      : returned;
  s.trace({
    type: 'tool_complete',
    runId: s.runId,
    iteration: s.iterations,
    toolName,
    toolCallId: toolCall.id,
    durationMs,
    resultPreview: preview(result),
    resultChars,
    ...(classified ? { outcome: classified.outcome } : {}),
    ...(classified?.exitCode !== undefined
      ? { exitCode: classified.exitCode }
      : {}),
    ...(page?.newPage ? { newPage: true as const } : {}),
  });
  const webTrust = s.trustByCall.get(toolCall.id);
  s.trustByCall.delete(toolCall.id);
  const artifacts = s.artifactsByCall.get(toolCall.id);
  s.artifactsByCall.delete(toolCall.id);
  await s.record.complete(
    toolCall.id,
    toolName,
    result,
    durationMs,
    preview(result, RESULT_PREVIEW_MAX),
    {
      outcome: classified?.outcome === 'error' ? 'error' : 'ok',
      ...(webTrust ? { webTrust } : {}),
      ...(artifacts?.length ? { artifacts } : {}),
    },
  );
  if (s.flags.windowGuard) {
    await guardResultWindow(s, {
      toolCallId: toolCall.id,
      name: toolName,
      rawArgs: toolCall.type === 'function' ? toolCall.function.arguments : '',
      content: result,
    });
  }
  if (page) {
    if (classified?.outcome !== 'error') raiseForBrowser(s);
    if (page.verdict !== 'run') {
      tracePolicyDecision(
        s,
        'guard',
        [`page_repeat_${page.verdict}:${toolName}`],
        'the same browser call with no new page since',
        { tries: page.tries, ...page.inputs },
      );
    }
    if (page.verdict !== 'stop') return 'ok';
    noteLimit(
      s,
      limitMessage(
        'limit.outcome',
        `browser: the same call ${page.tries} times with no new page: ${toolName}`,
      ),
    );
    return 'halted';
  }
  const changed = changeSucceeded(s, toolName, result);
  if (changed || s.traitsOf(toolName)?.effect === 'command') {
    s.page.workspaceChanged();
  }
  const settled = s.admission.settled({ toolName, tool, args, result, changed });
  const advice = settled.nearStuck ? advisorNote(s) : null;
  if (advice !== null) pushHarnessNote(s, advice);
  if (settled.halt !== null) {
    noteLimit(s, settled.halt);
    return 'halted';
  }
  return 'ok';
}

async function settleThrown(
  s: RunState,
  call: ReadyToolCall,
  error: unknown,
): Promise<void> {
  if (isPageCall(s, call)) s.page.threw();
  s.pendingImages.delete(call.toolCall.id);
  s.artifactsByCall.delete(call.toolCall.id);
  const errorMessage = error instanceof Error ? error.message : String(error);
  s.trace({
    type: 'tool_error',
    runId: s.runId,
    iteration: s.iterations,
    toolName: call.toolName,
    toolCallId: call.toolCall.id,
    error: errorMessage,
  });
  await s.record.fail(call.toolCall.id, errorMessage);
}

async function invokeReadyCall(
  s: RunState,
  call: ReadyToolCall,
): Promise<{ result: string; resultChars: number; durationMs: number }> {
  const started = Date.now();
  const raw = await runTool(s, call, buildToolContext(s, call.toolCall.id));
  return {
    result: shapeToolResult(
      s,
      call.toolName,
      call.args,
      raw,
      call.toolCall.id,
    ),
    resultChars: raw.length,
    durationMs: Date.now() - started,
  };
}

async function executeReadyCall(
  s: RunState,
  call: ReadyToolCall,
  remainingOnAbort: ChatCompletionMessageToolCall[],
): Promise<BatchOutcome> {
  startCall(s, call);
  const startedAt = Date.now();
  try {
    const invoked = await invokeReadyCall(s, call);
    return await settleReturned(
      s,
      call,
      invoked.result,
      invoked.resultChars,
      invoked.durationMs,
    );
  } catch (error) {
    if (s.signal?.aborted) {
      await s.record.skip(remainingOnAbort, 'Skipped: run cancelled.');
      throwIfAborted(s.signal);
    }
    if (error instanceof ChoiceSkipped) {
      await s.record.complete(
        call.toolCall.id,
        call.toolName,
        USER_SKIPPED_CHOICE,
        Date.now() - startedAt,
        preview(USER_SKIPPED_CHOICE, 200),
        { outcome: 'skipped' },
      );
      await s.record.skip(
        remainingOnAbort.slice(1),
        'Skipped: user deferred this choice.',
      );
      return 'deferred';
    }
    await settleThrown(s, call, error);
    return 'ok';
  }
}

async function runSerial(
  s: RunState,
  batch: ReadyToolCall[],
  remainingAfter: ChatCompletionMessageToolCall[] = [],
): Promise<BatchOutcome> {
  for (let i = 0; i < batch.length; i++) {
    const call = batch[i];
    if (!call) continue;
    if (s.page.turnFailed() && isPageCall(s, call)) {
      await s.record.skip([call.toolCall], PAGE_TURN_STOPPED);
      continue;
    }
    const outcome = await executeReadyCall(s, call, [
      ...batch.slice(i).map((item) => item.toolCall),
      ...remainingAfter,
    ]);
    if (outcome !== 'ok') return outcome;
  }
  return 'ok';
}

async function executeReadyBatch(
  s: RunState,
  batch: ReadyToolCall[],
  remainingAfter: ChatCompletionMessageToolCall[],
): Promise<BatchOutcome> {
  if (
    batch.length <= 1 ||
    batch.some(
      (call) => call.tool.risk === 'write' || call.tool.risk === 'exec',
    )
  ) {
    return runSerial(s, batch, remainingAfter);
  }

  for (const call of batch) startCall(s, call);

  const settled = await Promise.all(
    batch.map(async (call) => {
      try {
        const invoked = await invokeReadyCall(s, call);
        return { call, ok: true as const, ...invoked };
      } catch (error) {
        return { call, ok: false as const, error };
      }
    }),
  );

  if (s.signal?.aborted) {
    await s.record.skip(
      [...batch.map((call) => call.toolCall), ...remainingAfter],
      'Skipped: run cancelled.',
    );
    throwIfAborted(s.signal);
  }

  let outcomeHalted = false;
  for (const item of settled) {
    if (item.ok) {
      const outcome = await settleReturned(
        s,
        item.call,
        item.result,
        item.resultChars,
        item.durationMs,
      );
      if (outcome === 'halted') outcomeHalted = true;
    } else {
      await settleThrown(s, item.call, item.error);
    }
  }
  return outcomeHalted ? 'halted' : 'ok';
}

/**
 * Run one model turn's tool calls: admit each through the gates, run them in
 * stages, then shrink the prompt and add any steering notes. Returns the
 * run's result when this turn ends it, or null to take another model turn.
 */
export async function runToolTurn(
  s: RunState,
  turn: ModelTurn,
): Promise<CoreResult | null> {
  const ready: ReadyToolCall[] = [];
  let halt: Extract<AdmitResult, { kind: 'halt' }> | null = null;
  let haltIndex = 0;
  s.steering.startTurn();
  for (let index = 0; index < turn.toolCalls.length; index++) {
    if (s.signal?.aborted) {
      await s.record.skip(
        turn.toolCalls.slice(index),
        'Skipped: run cancelled.',
      );
      throwIfAborted(s.signal);
    }

    const toolCall = turn.toolCalls[index];
    if (!toolCall) continue;

    const admitted = await admitToolCall(s, toolCall);
    if (admitted.kind === 'halt') {
      halt = admitted;
      haltIndex = index;
      break;
    }
    if (admitted.kind === 'filled') continue;
    ready.push(admitted.call);
  }

  const reportOnlyLimit = s.admission.endTurn(halt !== null);
  if (reportOnlyLimit !== null) {
    noteLimit(s, reportOnlyLimit);
    return await completeAfterLimit(s);
  }

  const gatedStreak = s.steering.endTurn(halt !== null, turn.toolCalls.length);
  if (gatedStreak !== null) {
    noteLimit(
      s,
      limitMessage(
        'limit.research',
        `${gatedStreak} turns in a row only retried closed web tools`,
      ),
    );
    return await completeAfterLimit(s);
  }

  const staged: Record<ToolStage, ReadyToolCall[]> = {
    skill: [],
    read: [],
    network: [],
    subagent: [],
    exec: [],
    mutate: [],
  };
  for (const call of ready) {
    staged[toolStage(call.tool)].push(call);
  }
  const pageCalls = ready.filter((call) => isPageCall(s, call));
  s.page.startTurn(
    pageCalls.length,
    pageCalls.filter((call) => s.traitsOf(call.toolName)?.observe !== true).length,
  );
  const singleRead =
    turn.toolCalls.length === 1 &&
    ready.length === 1 &&
    staged.read.length === 1;
  s.serialReadTurns = singleRead ? s.serialReadTurns + 1 : 0;
  s.serialReadNoteDue =
    singleRead && s.serialReadTurns % SERIAL_READ_NOTE_EVERY === 0;

  let batchOutcome: BatchOutcome = 'ok';
  for (const stageBatch of [staged.skill, staged.read] as const) {
    batchOutcome = await executeReadyBatch(s, stageBatch, []);
    if (batchOutcome !== 'ok') break;
  }
  if (batchOutcome === 'ok') {
    for (const stageBatch of [
      staged.network,
      staged.exec,
      staged.mutate,
    ] as const) {
      batchOutcome = await runSerial(s, stageBatch);
      if (batchOutcome !== 'ok') break;
    }
  }
  if (batchOutcome === 'ok') {
    batchOutcome = await executeReadyBatch(s, staged.subagent, []);
  }
  if (batchOutcome === 'deferred') {
    await s.record.skip(turn.toolCalls, 'Skipped: user deferred this choice.');
    return await completeAfterDeferredChoice(s);
  }
  if (batchOutcome === 'halted') {
    const skipDetail = s.lastLimitReason?.startsWith('limit.outcome:')
      ? limitMessage('limit.outcome', 'Skipped: tool call limit reached.')
      : SKIP_LIMIT_REACHED;
    await s.record.skip(turn.toolCalls, skipDetail);
    return await completeAfterLimit(s);
  }
  if (halt) {
    return await finishHalt(s, halt, haltIndex, turn.toolCalls);
  }
  if (s.stopContent !== undefined) {
    return await finishRequestedStop(s, s.stopContent, turn.usage);
  }

  showToolImages(s);
  await manageResidency(s);
  for (const note of [progressNote(s), budgetNote(s)]) {
    if (note !== null) pushHarnessNote(s, note);
  }
  emitTurnCompleted(s, s.iterations, turn.usage);
  return null;
}
