'use client';

import { useEffect, useState } from 'react';
import { ShieldAlert } from 'lucide-react';
import type { ApprovalAction } from '@agent/agent-models';
import { Button } from '@/components/ui/button';
import type { PendingApproval } from './chat-store';

/**
 * Zone 3 — needs you, but it is not the agent asking: the harness paused on
 * a spawn the decision table could not clear on its own, or on an action on a
 * web page. It never rides the
 * offer_choice surface (the model can call that tool), so the reader can
 * tell a harness permission ask from a model-authored lookalike.
 *
 * The option list comes from the server, deny first: a host that auto-answers
 * the first option fails closed. A network ask never offers "always allow",
 * and an ask with nothing to graduate offers only deny and allow once. The
 * durable record is the tool result row; this card is live state only.
 */
export function ApprovalCard({
  approval,
  onResolve,
}: {
  approval: PendingApproval | null;
  onResolve: (approvalId: string, action: ApprovalAction) => Promise<void>;
}) {
  const [busy, setBusy] = useState<ApprovalAction | null>(null);
  const approvalId = approval?.approvalId ?? '';

  useEffect(() => {
    setBusy(null);
  }, [approvalId]);

  if (!approval) return null;

  const act = async (action: ApprovalAction) => {
    if (busy) return;
    setBusy(action);
    try {
      await onResolve(approval.approvalId, action);
    } finally {
      // answerApproval owns the error toast; this only releases the busy
      // state, on success and failure alike.
      setBusy(null);
    }
  };

  return (
    <section
      className="min-w-0 overflow-hidden rounded-lg border border-primary/40 bg-card"
      aria-label="The agent needs your approval"
      aria-live="polite"
    >
      <div className="flex items-start gap-2.5 px-4 pt-3.5 pb-2">
        <ShieldAlert
          className="mt-0.5 size-4 shrink-0 text-primary"
          strokeWidth={1.75}
        />
        <div className="min-w-0 flex-1">
          <p className="text-[length:var(--text-body)] font-medium leading-relaxed text-foreground">
            {approval.kind === 'browser'
              ? 'Allow this in your browser?'
              : 'Run this command?'}
          </p>
          <code className="type-ui mt-1 block overflow-x-auto rounded-md border border-border/60 bg-background px-2.5 py-1.5 font-mono text-foreground">
            {approval.command}
          </code>
          {approval.matchedRule &&
          approval.options.some((option) => option.id === 'allow-always') ? (
            <p className="type-caption mt-1.5 text-subtle-foreground">
              Always allow remembers{' '}
              {approval.kind === 'path' ? 'the path' : 'the command prefix'}{' '}
              <code className="font-mono">
                {approval.matchedRule.join(' ')}
              </code>
            </p>
          ) : null}
        </div>
      </div>
      <div
        className="flex flex-wrap items-center justify-end gap-2 border-t border-border/60 px-4 py-2.5"
        role="group"
        aria-label="Approval actions"
      >
        {approval.options.map((option) => (
          <Button
            key={option.id}
            type="button"
            size="sm"
            variant={
              option.id === 'deny'
                ? 'ghost'
                : option.id === 'allow-once'
                  ? 'default'
                  : 'secondary'
            }
            className={
              option.id === 'deny'
                ? 'text-muted-foreground hover:text-foreground'
                : undefined
            }
            disabled={busy !== null}
            onClick={() => void act(option.id)}
          >
            {busy === option.id ? 'Sending…' : option.label}
          </Button>
        ))}
      </div>
    </section>
  );
}