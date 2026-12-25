import {
  useState,
  useCallback,
  useRef,
  useEffect,
  useSyncExternalStore,
} from 'react';
import {
  isWorkspaceKind,
  normalizeRunPosture,
  type ApprovalAction,
  type SentAttachment,
  type ThreadKind,
} from '@agent/agent-models';
import {
  DEFAULT_COMPOSER_PREFS,
  readStoredComposerPrefs,
  writeStoredModel,
  writeStoredProvider,
} from '@/features/composer/composer-prefs';
import { useResolvedOptions } from '@/features/models/use-resolved-options';
import type { ComposerOptions } from '../../api/agent-client';
import { fetchThread } from '../../api/thread-client';
import {
  ensureThreadsLoaded,
  getThreadsSnapshot,
  subscribeThreads,
  updateThread,
} from '../threads/thread-cache';
import { setWorkspaceRoot } from '../threads/space-store';
import { initialChatState } from './chat-store';
import {
  createThreadSession,
  type ChoiceAnswer,
  type ThreadSession,
  type ThreadView,
} from './thread-session';

const EMPTY_VIEW: ThreadView = {
  ledger: 'loading',
  messages: [],
  chat: initialChatState(),
  queued: null,
  starting: false,
};
const getEmptyView = () => EMPTY_VIEW;
const noSubscription = () => () => undefined;

// Server-safe start; stored prefs are applied after mount (see below).
const defaultComposerOptions = (): ComposerOptions => ({
  webSearch: true,
  browser: false,
  ...DEFAULT_COMPOSER_PREFS,
  posture: 'agent',
});

/**
 * React adapter over one thread's session (see thread-session.ts) plus the
 * composer's options, which are UI preferences and live here.
 */
export function useAgentRun(threadId: string) {
  const [session, setSession] = useState<ThreadSession | null>(null);
  // Callbacks read the live session, including effects in the same commit.
  const sessionRef = useRef<ThreadSession | null>(null);
  const [chosenOptions, setComposerOptions] = useState<ComposerOptions>(
    defaultComposerOptions,
  );
  const composerOptions = useResolvedOptions(chosenOptions);
  const [threadKind, setThreadKind] = useState<ThreadKind>('home');
  const [isSubagentThread, setIsSubagentThread] = useState(false);

  // Browser storage is read after mount so the server HTML matches the first
  // client render. Declared before the thread fetch: the thread's own provider,
  // model and window mode (async) still win.
  useEffect(() => {
    const stored = readStoredComposerPrefs();
    setComposerOptions((prev) => ({ ...prev, ...stored }));
  }, []);

  useEffect(() => {
    const next = createThreadSession(threadId);
    sessionRef.current = next;
    setSession(next);
    return () => {
      next.dispose();
      if (sessionRef.current === next) sessionRef.current = null;
    };
  }, [threadId]);

  const view = useSyncExternalStore(
    session?.subscribe ?? noSubscription,
    session?.getSnapshot ?? getEmptyView,
    getEmptyView,
  );

  useEffect(() => {
    let cancelled = false;
    void fetchThread(threadId).then((thread) => {
      if (cancelled || !thread) return;
      const workspace = isWorkspaceKind(thread.kind);
      setThreadKind(workspace ? 'workspace' : 'home');
      setIsSubagentThread(thread.parentThreadId !== undefined);
      setWorkspaceRoot(workspace && thread.workspaceRoot ? thread.workspaceRoot : null);
      setComposerOptions((prev) => ({
        ...prev,
        ...(thread.provider ? { provider: thread.provider } : {}),
        model: thread.model || prev.model,
        contextWindowMode:
          thread.contextWindowMode ?? prev.contextWindowMode ?? 'default',
      }));
    });
    return () => {
      cancelled = true;
    };
  }, [threadId]);

  const setComposerOptionsPersisted = useCallback(
    (options: ComposerOptions) => {
      setComposerOptions(options);
      writeStoredProvider(options.provider);
      writeStoredModel(options.provider, options.model);
      if (options.model) void updateThread(threadId, { provider: options.provider, model: options.model });
    },
    [threadId],
  );

  const sendMessage = useCallback(
    async (
      content: string,
      options: Partial<ComposerOptions> = {},
      attachments?: SentAttachment[],
    ) => {
      await sessionRef.current?.send(
        content,
        {
          webSearch: options.webSearch ?? composerOptions.webSearch,
          browser: options.browser ?? composerOptions.browser,
          provider: options.provider ?? composerOptions.provider,
          model: options.model ?? composerOptions.model,
          thinking: options.thinking ?? composerOptions.thinking,
          posture: normalizeRunPosture(options.posture ?? composerOptions.posture),
          ...(options.skills ? { skills: options.skills } : {}),
          contextWindowMode:
            options.contextWindowMode ?? composerOptions.contextWindowMode ?? 'default',
        },
        attachments,
      );
    },
    [composerOptions],
  );

  const editQueuedMessage = useCallback(() => {
    const queued = sessionRef.current?.takeQueued();
    if (!queued) return null;
    return {
      content: queued.content,
      attachments: queued.attachments,
      skills: queued.skills,
    };
  }, []);

  const retryLastResponse = useCallback(
    (restoreFiles?: boolean) => sessionRef.current?.retry(composerOptions, restoreFiles),
    [composerOptions],
  );
  const editLastUserMessage = useCallback(
    (messageId: string, content: string, restoreFiles?: boolean) =>
      sessionRef.current?.edit(messageId, content, composerOptions, restoreFiles),
    [composerOptions],
  );

  return {
    ledger: view.ledger,
    reloadLedger: () => sessionRef.current?.reload(),
    messages: view.messages,
    chatState: view.chat,
    queuedMessage: view.queued,
    composerOptions,
    setComposerOptions: setComposerOptionsPersisted,
    sendMessage,
    sendQueuedNow: () =>
      sessionRef.current?.sendQueuedNow(normalizeRunPosture(composerOptions.posture)),
    editQueuedMessage,
    retryLastResponse,
    editLastUserMessage,
    stopGeneration: () => sessionRef.current?.stop(),
    resolvePendingChoice: (choiceId: string, answer: ChoiceAnswer) =>
      sessionRef.current?.answerChoice(choiceId, answer) ?? Promise.resolve(),
    resolvePendingApproval: (approvalId: string, action: ApprovalAction) =>
      sessionRef.current?.answerApproval(approvalId, action) ?? Promise.resolve(),
    isRunning: view.starting || view.chat.activeRun !== null,
    threadKind,
    isSubagentThread,
  };
}

export function useThreads() {
  const threads = useSyncExternalStore(
    subscribeThreads,
    getThreadsSnapshot,
    getThreadsSnapshot,
  );
  useEffect(() => {
    ensureThreadsLoaded();
  }, []);
  return threads;
}
