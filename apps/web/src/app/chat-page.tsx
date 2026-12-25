'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { normalizeRunPosture } from '@agent/agent-models';
import { ChatHeader } from '@/features/conversation/chat-header';
import { MessageList } from '@/features/conversation/message-list';
import { ChatInput } from '@/features/composer/chat-input';
import { stopReadAloud } from '@/features/conversation/read-aloud';
import { ChatShell } from '@/components/shell/chat-shell';
import { SessionCard } from '@/features/session/session-card';
import { useAgentRun } from '@/features/conversation/use-agent-run';
import { takePendingMessage } from '@/api/agent-client';

export default function ChatThreadPage({ threadId }: { threadId: string }) {
  const {
    ledger,
    reloadLedger,
    messages,
    chatState,
    sendMessage,
    sendQueuedNow,
    editQueuedMessage,
    queuedMessage,
    composerOptions,
    setComposerOptions,
    isRunning,
    stopGeneration,
    resolvePendingChoice,
    resolvePendingApproval,
    retryLastResponse,
    editLastUserMessage,
    threadKind,
    isSubagentThread,
  } = useAgentRun(threadId);
  const sentPendingRef = useRef(false);
  const [sessionOpen, setSessionOpen] = useState(true);

  // Read-aloud follows the thread: leaving it removes the Stop button, so the
  // page stops playback rather than leaving audio nobody can reach.
  useEffect(() => () => stopReadAloud(), [threadId]);

  useEffect(() => {
    if (sentPendingRef.current) return;
    const pending = takePendingMessage(threadId);
    if (!pending) return;
    sentPendingRef.current = true;
    const provider = pending.provider ?? 'cloud';
    const model = pending.model ?? '';
    setComposerOptions({
      webSearch: pending.webSearch ?? true,
      browser: pending.browser ?? false,
      provider,
      model,
      thinking: pending.thinking,
      posture: normalizeRunPosture(pending.posture),
      contextWindowMode: pending.contextWindowMode ?? 'default',
    });
    void sendMessage(
      pending.content,
      {
        webSearch: pending.webSearch ?? true,
        browser: pending.browser ?? false,
        provider,
        model,
        thinking: pending.thinking,
        posture: normalizeRunPosture(pending.posture),
        ...(pending.skills ? { skills: pending.skills } : {}),
        contextWindowMode: pending.contextWindowMode ?? 'default',
      },
      pending.attachments,
    );
  }, [threadId, sendMessage, setComposerOptions]);

  const onContinue = useCallback(
    () => sendMessage('Continue from where the last run stopped.'),
    [sendMessage],
  );

  return (
    <ChatShell
      header={
        <ChatHeader
          threadId={threadId}
          sessionOpen={sessionOpen}
          onToggleSession={() => setSessionOpen((open) => !open)}
        />
      }
      overlay={
        sessionOpen ? (
          <SessionCard
            threadId={threadId}
            activeRun={chatState.activeRun}
            kind={threadKind}
            composerOptions={composerOptions}
          />
        ) : null
      }
      footer={
        <div className="relative flex min-w-0 flex-col">
          {chatState.pendingChoices.length > 0 ||
          chatState.pendingApprovals.length > 0 ? (
            <LiveDock />
          ) : null}
          {isSubagentThread ? (
            <div className="px-4 py-3 text-center text-xs text-muted-foreground">
              Sub-agent thread — read-only
            </div>
          ) : (
            <ChatInput
              key={threadId}
              draftScope={threadId}
              threadId={threadId}
              onSend={sendMessage}
              isRunning={isRunning}
              queuedMessage={queuedMessage}
              onSendQueuedNow={() => void sendQueuedNow()}
              onEditQueued={editQueuedMessage}
              composerOptions={composerOptions}
              showPostureChips={threadKind === 'workspace'}
              onComposerOptionsChange={setComposerOptions}
              onStop={() => void stopGeneration()}
              activeRun={chatState.activeRun}
              choicePending={chatState.pendingChoices.length > 0}
            />
          )}
        </div>
      }
    >
      <MessageList
        ledger={ledger}
        onReload={reloadLedger}
        messages={messages}
        chatState={chatState}
        isRunning={isRunning}
        threadKind={threadKind}
        onRetryLastResponse={retryLastResponse}
        onEditLastUserMessage={editLastUserMessage}
        onResolveChoice={resolvePendingChoice}
        onResolveApproval={resolvePendingApproval}
        {...(isSubagentThread ? {} : { onContinue })}
      />
    </ChatShell>
  );
}

/** Composer-adjacent pause while a choice or approval waits; live run status sits on the live cursor in the turn. */
function LiveDock() {
  return (
    <div className="relative z-10 px-4 pt-2 sm:px-6">
      <div className="reading-text-width">
        <div
          className="type-ui flex h-8 w-full min-w-0 items-center gap-2 rounded-lg border border-border/60 bg-card px-3 text-left text-muted-foreground"
          role="status"
          aria-live="polite"
        >
          <span className="size-1.5 shrink-0 rounded-full bg-[var(--status-ok)]" />
          <span className="shrink-0 text-foreground">
            Waiting for your answer
          </span>
        </div>
      </div>
    </div>
  );
}
