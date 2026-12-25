/** The mid-run compaction: the run's older steps become one summary when the prompt passes the hard cap. */
import {
  CHARS_PER_TOKEN,
  hardCapTokens,
  restoreFilesTokens,
} from '@agent/agent-models';

import {
  foldRunRange,
  replaceRunWithRecap,
  runCut,
  type Recap,
  type StepRange,
} from '../context/recap';
import { readRestoredFiles } from '../context/restore-files';
import {
  acceptRunSummary,
  buildRunSummaryMessages,
  changedFilesFrom,
} from '../context/sectioned-summary';
import type { ChangedFile } from '../context/situation';
import { estimatePromptTokens } from '../model/estimate-prompt-tokens';
import { noTools } from '../tools/types';
import { callModel } from './call-model';
import { commitFold, promptTokens, runPrompt, setRecap } from './reshape';
import type { RunState } from './run-state';
import { tracePolicyDecision } from './trace-step';

/**
 * The mid-run hard cap (`hardCapTokens`, 90% of the window, at most the
 * input budget), checked by the loop at every turn boundary. Past it, one
 * forced compaction: a tools-off model call summarizes this run's
 * removable steps (the sectioned summary, the prior recap folded in), with
 * the extractive recap as the fallback when the call fails or its reply is
 * not in shape. The run then continues with the same id. The kept steps
 * can alone exceed the cap, so a prompt still over it cuts deeper once,
 * keeping only the last step. Under the cap, the files the folded steps
 * edited join the recap as its files (`restoreFilesAfterCut`). Still over afterwards — or nothing
 * removable, because earlier turns fill the window — it returns why, and
 * the loop stops the run as `limit.context` (resumable) instead of looping;
 * the host compacts the thread after the run, so the next run starts
 * smaller. Core never rewrites the prefix before `runStart`. Returns null
 * when the prompt is under the cap.
 */
export async function enforceHardCap(s: RunState): Promise<string | null> {
  const cap = hardCapTokens(s.contextBudget);
  if (promptTokens(s) <= cap) return null;
  const keeps =
    s.contextBudget.inRunKeepToolResults > 1
      ? [s.contextBudget.inRunKeepToolResults, 1]
      : [1];
  const edited: string[] = s.recap?.files.map((file) => file.path) ?? [];
  let compacted = false;
  for (const keep of keeps) {
    const prior: Recap | null = s.recap ? { ...s.recap, files: [] } : null;
    const prompt = runPrompt(s, keep);
    const cut = runCut(prompt, prior);
    if (!cut) continue;
    const beforeTokens = promptTokens(s);
    edited.push(...editedIn(s, cut).map((file) => file.path));
    const summary = await summarizeRunSteps(s, cut, prior);
    const write = summary
      ? replaceRunWithRecap(prompt, cut, summary, prior)
      : await foldRunRange(prompt, cut, prior, {
          putBlob: (text) => s.webSources.putBlob(text),
          stepOf: (toolCallId) => s.task.callIteration(toolCallId),
        });
    compacted = true;
    const afterTokens = promptTokens(s);
    commitFold(s, { ...write, beforeTokens, afterTokens }, 'hard_cap');
    tracePolicyDecision(
      s,
      'boundary',
      ['boundary:hard_cap'],
      'forced mid-run compaction at the hard cap',
      { beforeTokens, afterTokens, cap: Math.round(cap) },
    );
    if (afterTokens <= cap) {
      await restoreFilesAfterCut(s, newestLast(edited), cap - afterTokens);
      return null;
    }
  }
  return compacted
    ? `context still over the hard cap after mid-run compaction (${promptTokens(s)} of ${Math.round(cap)} tokens); the thread compacts before the next run`
    : `context over the hard cap (${promptTokens(s)} of ${Math.round(cap)} tokens) and this run has no removable steps: earlier turns fill the window; the thread compacts before the next run`;
}

/** Files the steps about to fold changed, oldest first. */
function editedIn(s: RunState, cut: StepRange): ChangedFile[] {
  return changedFilesFrom(
    s.prompt.list.slice(0, cut.cutEnd),
    cut.start,
    s.traitsOf,
    (toolCallId) => s.record.outcomeOf(toolCallId),
  );
}

/** Each path once, at the place of its newest edit. */
function newestLast(paths: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (let i = paths.length - 1; i >= 0; i--) {
    const path = paths[i];
    if (path === undefined || seen.has(path)) continue;
    seen.add(path);
    out.unshift(path);
  }
  return out;
}

async function restoreFilesAfterCut(
  s: RunState,
  edited: readonly string[],
  room: number,
): Promise<void> {
  const budget = Math.min(restoreFilesTokens(s.contextBudget), room / 2);
  const files = await readRestoredFiles(s.config.workspaceRoot, edited, budget);
  if (files.length === 0 || !s.recap) return;
  setRecap(s, { ...s.recap, files });
  tracePolicyDecision(
    s,
    'boundary',
    ['boundary:restore_files'],
    'files the folded steps edited, put back after the hard cap',
    {
      files: files.length,
      tokens: Math.round(
        files.reduce((sum, file) => sum + file.content.length, 0) /
          CHARS_PER_TOKEN,
      ),
    },
  );
}

/** A tools-off model call that summarizes the steps; null when it fails or its reply is not in shape. */
async function summarizeRunSteps(
  s: RunState,
  cut: StepRange,
  prior: Recap | null,
): Promise<string | null> {
  const messages = buildRunSummaryMessages({
    messages: s.prompt.list,
    start: cut.start,
    end: cut.cutEnd,
    ...(prior?.body ? { previousSummary: prior.body } : {}),
    traitsOf: s.traitsOf,
  });
  const estimatedPrompt = estimatePromptTokens(messages);
  try {
    const { turn } = await callModel(s, {
      messages,
      tools: noTools(),
      estimatedPrompt,
      what: 'hard-cap summary call',
      final: true,
      internal: true,
    });
    return acceptRunSummary(turn.content, editedIn(s, cut));
  } catch (error) {
    if (s.signal?.aborted) throw error;
    return null;
  }
}
