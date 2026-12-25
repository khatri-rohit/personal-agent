/** What a tool receives with its arguments: the host's ports, bound to this run and this call. */
import type { ChatCompletionMessageParam } from 'openai/resources/chat/completions';

import type { ToolContext } from '@agent/agent-models';

import { UNTRUSTED_WEB_BEGIN } from '../tools/web/trust';
import type { RunState } from './run-state';
import { tracePolicyDecision } from './trace-step';

/** The context of one call. Without a call id (the admission check) nothing can be attached to a call. */
export function buildToolContext(
  s: RunState,
  toolCallId?: string,
): ToolContext {
  return {
    runId: s.runId,
    threadId: s.threadId,
    origin: s.origin,
    signal: s.signal ?? new AbortController().signal,
    ...(s.config.workspaceRoot !== undefined
      ? { workspaceRoot: s.config.workspaceRoot }
      : {}),
    ...userPorts(s, toolCallId),
    ...subagentPort(s),
    requestStop: (content) => {
      s.stopContent = content;
    },
    ...(toolCallId ? attachmentPorts(s, toolCallId) : {}),
    ...(s.config.browser ? { browser: s.config.browser } : {}),
    ...(s.config.browser && toolCallId
      ? { page: s.page.contextFor(toolCallId) }
      : {}),
    readBrowserPage: () =>
      s.page.hasShownPage() || s.prompt.list.some(holdsBrowserText),
    ...webPorts(s, toolCallId),
    trace: s.trace,
  };
}

/** Questions to the user. The run's wall clock stops while one is open, and the call that asks has not acted yet. */
function userPorts(
  s: RunState,
  toolCallId: string | undefined,
): Pick<ToolContext, 'offerChoice' | 'requestApproval' | 'approvalRules'> {
  const { offerChoice, requestApproval, approvalRules } = s.config;
  const ask = <T>(question: Promise<T>): Promise<T> => {
    const answer = s.budget.waitingOnUser(question);
    return toolCallId ? s.record.whileAsking(toolCallId, answer) : answer;
  };
  return {
    ...(offerChoice
      ? {
          offerChoice: (request) => ask(offerChoice(request)),
        }
      : {}),
    ...(requestApproval
      ? {
          requestApproval: async (request) => {
            const askedAt = Date.now();
            const answer = await ask(requestApproval(request));
            tracePolicyDecision(
              s,
              'approval',
              [`${request.kind}:${answer.action}`],
              request.asks.map(({ reason }) => reason).join('; ') ||
                request.command,
              { waitedMs: Date.now() - askedAt },
            );
            return answer;
          },
        }
      : {}),
    ...(approvalRules ? { approvalRules } : {}),
  };
}

function subagentPort(s: RunState): Pick<ToolContext, 'spawnSubagent'> {
  const { config } = s;
  const { subagents } = config;
  if (!subagents || !s.can.delegate) return {};
  return {
    spawnSubagent: async (spec) => {
      const plan = s.flags.planFollow ? await s.plan.takenNow() : null;
      return subagents(spec, {
        runId: s.runId,
        threadId: s.threadId,
        model: config.model,
        ...(config.provider ? { provider: config.provider } : {}),
        ...(config.price ? { price: config.price } : {}),
        depth: config.depth ?? 0,
        posture: s.posture,
        signal: s.signal ?? new AbortController().signal,
        ...(config.workspaceRoot !== undefined
          ? { workspaceRoot: config.workspaceRoot }
          : {}),
        toolNames: [...s.tools.byName.keys()],
        contextBudget: s.contextBudget,
        flags: s.flags,
        remainingPromptTokens: s.budget.remaining(),
        forkMessages: () => messagesBeforeTurn(s.prompt.list),
        ...(s.userRequest !== undefined ? { userRequest: s.userRequest } : {}),
        ...(plan ? { plan } : {}),
        webTrust: () => s.webSources.snapshot(),
        ...(config.emit ? { emit: config.emit } : {}),
        ...(config.pinnedSkills ? { pinnedSkills: config.pinnedSkills } : {}),
        ...(config.recordCalls ? { recordCalls: true } : {}),
        ...(config.capacity ? { capacity: config.capacity } : {}),
        chargeUsage: (child) => s.budget.chargeChild(child),
        trace: s.trace,
        iteration: () => s.iterations,
      });
    },
  };
}

/** Images and files of this call; `showImage` only for a model that sees images. */
function attachmentPorts(
  s: RunState,
  toolCallId: string,
): Pick<ToolContext, 'showImage' | 'saveImage'> {
  const { supportsVision, saveImage } = s.config;
  return {
    ...(supportsVision
      ? {
          showImage: (dataUrl: string, label?: string) =>
            s.attachments.addImage(toolCallId, dataUrl, label),
        }
      : {}),
    ...(saveImage
      ? {
          saveImage: async (dataUrl: string) => {
            const artifact = await saveImage(dataUrl);
            if (artifact) s.attachments.addFile(toolCallId, artifact);
            return artifact;
          },
        }
      : {}),
  };
}

/** Stored texts and the web sources this run may read; what a call opens is also kept with the call. */
function webPorts(s: RunState, toolCallId: string | undefined) {
  const { webSources, attachments } = s;
  return {
    putBlob: (text) => webSources.putBlob(text),
    readBlob: (sha, offset, length) => webSources.readBlob(sha, offset, length),
    noteTrustedWebUrls: (urls) => {
      webSources.noteTrustedUrls(urls);
      if (toolCallId) attachments.trustOf(toolCallId).urls.push(...urls);
    },
    noteWebSource: (source) => {
      webSources.noteSource(source);
      if (!toolCallId) return;
      const { sha256, url, title } = source;
      attachments.trustOf(toolCallId).sources.push({ sha256, url, title });
    },
    getWebSource: (sha) => webSources.get(sha),
    getWebSourceByUrl: (url) => webSources.getByUrl(url),
    trustsWebUrl: (url) => webSources.trustsUrl(url),
    trustsWebSha: (sha) => webSources.trustsSha(sha),
  } satisfies Partial<ToolContext>;
}

/** The prompt as it was before the tool calls now running: what a forked child starts from. */
function messagesBeforeTurn(
  list: ChatCompletionMessageParam[],
): ChatCompletionMessageParam[] {
  for (let i = list.length - 1; i >= 0; i--) {
    const message = list[i];
    if (message?.role === 'assistant' && message.tool_calls?.length)
      return list.slice(0, i);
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
