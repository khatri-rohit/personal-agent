import type { ApprovalAction } from '@agent/agent-models';

import type { AgentService } from '../service';

/**
 * The user answered a spawn approval. The manager wakes the run; this
 * graduates the rule the ask matched — "allow this session" into memory,
 * "always allow" into AGENT_HOME/allowlists. Deny and allow-once graduate
 * nothing. Graduation lands after the run is already moving; the next spawn
 * reads the rules live, so at worst it asks once more (never runs unasked).
 */
export async function resolveApproval(
  service: AgentService,
  runId: string,
  approvalId: string,
  action: ApprovalAction,
): Promise<'ok' | 'not_found' | 'invalid'> {
  const resolved = service.runs.resolveApproval(runId, approvalId, action);
  if (typeof resolved !== 'object') return resolved;
  // A browser permission is kept by the thread's browser, not as a workspace rule.
  if (resolved.request.kind === 'browser') return 'ok';
  if (action === 'allow-session' || action === 'allow-always') {
    const store = await service.threads();
    const root = store.getThread(resolved.threadId)?.workspaceRoot;
    if (root) {
      // Best-effort after the wake: the answer already reached the run, so a
      // failed write must not read as a failed approval (a retry would get
      // "already resolved"). The next spawn just asks once more.
      try {
        await service
          .approvals()
          .graduate(
            resolved.request,
            action === 'allow-session' ? 'session' : 'persistent',
            root,
          );
      } catch (error) {
        console.warn(
          '[approvals] allow-rule graduation failed:',
          error instanceof Error ? error.message : error,
        );
      }
    }
  }
  return 'ok';
}
