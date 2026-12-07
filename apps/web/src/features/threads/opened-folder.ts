import { sameWorkspaceRoot, type ChosenFolders } from '@agent/agent-models';

import { api } from '@/api/client';
import { setWorkspaceRoot } from './space-store';

/**
 * The command opens the page with the folder it was started in (`#folder=`;
 * empty = Home). Any page can link here, so only a folder the server already
 * knows was chosen is opened.
 */
export async function openFolderFromUrl(): Promise<void> {
  const raw = /^#folder=(.*)$/.exec(window.location.hash)?.[1];
  if (raw === undefined) return;
  window.history.replaceState(null, '', window.location.pathname + window.location.search);
  if (raw === '') return setWorkspaceRoot(null);
  try {
    const wanted = decodeURIComponent(raw);
    const res = await api.request('workspace.list');
    if (!res.ok) return;
    const { roots } = (await res.json()) as ChosenFolders;
    const chosen = roots.find((root) => sameWorkspaceRoot(root, wanted));
    if (chosen) setWorkspaceRoot(chosen);
  } catch {
    // No server, or not a link the command made: the page opens where it was.
  }
}
