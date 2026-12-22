/** Deleting a thread and everything that hangs off it, in one place. */
import type { AgentService } from '../service';
import { forgetCheckpoints } from './checkpoints';

/**
 * Delete a thread and clean up after it: its browser session, its learning
 * job, and the workspace's checkpoints once no thread uses that workspace
 * any more. False when the thread did not exist.
 */
export async function deleteThread(
  service: AgentService,
  threadId: string,
): Promise<boolean> {
  const store = await service.threads();
  const thread = store.getThread(threadId);
  if (!thread) return false;
  await service.browsers.forget(threadId);
  const ok = await store.deleteThread(threadId);
  if (!ok) return false;
  service.learning.cancel(threadId);
  const root = thread.workspaceRoot;
  if (
    root &&
    !store
      .listThreads({ includeSubagents: true })
      .some((other) => other.workspaceRoot === root)
  ) {
    void forgetCheckpoints(service.home(), root);
  }
  return true;
}
