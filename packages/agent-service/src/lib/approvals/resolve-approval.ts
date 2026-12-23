/**
 * Resolves a pending tool approval from the chat UI and persists always-allow rules.
 */

import type { ApprovalAction } from '@agent/agent-models';

import type { AgentService } from '../service';

/**
 * The user answered a spawn approval. The manager wakes the run; this
 * graduates what the ask said it would remember — "allow this session" into memory,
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
  if (action === 'allow-session' || action === 'allow-always') {
    const store = await service.threads();
    const root = store.getThread(resolved.threadId)?.workspaceRoot;
    if (root) {
      try {
        const scope = action === 'allow-session' ? 'session' : 'persistent';
        for (const { grant } of resolved.request.asks) {
          if (grant) await service.approvals().graduate(grant, scope, root);
        }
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
